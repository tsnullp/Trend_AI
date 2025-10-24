// jobs/rescore_keywords.js
import "dotenv/config";
import mongoose from "mongoose";

import Keyword from "../models/Keyword.js";
import KeywordEvent from "../models/KeywordEvent.js";
import VideoMetrics from "../models/VideoMetrics.js";

// ===== env =====
const WINDOW_DAYS = Number(process.env.MERGE_WINDOW_DAYS || 60);
const ALPHA = Number(process.env.SCORE_ALPHA_KEYWORD || 0.5);
const BETA = Number(process.env.SCORE_BETA_VIDEO || 0.5);

const W_VSR = Number(process.env.VIDEO_W_VSR || 0.45);
const W_REL = Number(process.env.VIDEO_W_REL || 0.35);
const W_VEL = Number(process.env.VIDEO_W_VEL || 0.2);
const FRESH_LAMBDA = Number(process.env.VIDEO_FRESHNESS_LAMBDA || 0.02);

const BATCH_LIMIT = Number(process.env.RESCORE_LIMIT || 2000); // 한 번에 최대 키워드 수

// ===== helpers =====
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function logNorm(x, denom = 10) {
  if (x == null || !isFinite(x)) return 0;
  const y = Math.log1p(Math.max(0, x));
  return clamp01(y / denom);
}
const SOURCE_BIAS = {
  comment: 0.1,
  title: 0.05,
  hashtag: -0.03,
  desc: 0,
  suggest: 0.02,
  chips: 0.02,
  video: 0.04,
};
function domainBoost(tags = []) {
  let b = 0;
  if (tags.includes("health")) b += 0.05;
  if (tags.includes("finance")) b += 0.04;
  if (tags.includes("lifestyle")) b += 0.02;
  if (tags.includes("social")) b += 0.02;
  return b;
}
function noisePenalty(text = "") {
  let p = 0;
  if (/(구독|이벤트|할인|특가|무료|광고)/.test(text)) p += 0.05;
  if (/(https?:\/\/|www\.)/.test(text)) p += 0.05;
  if (/^[\d\-\s]{6,}$/.test(text)) p += 0.05;
  return p;
}
function sourceWeight(source, fallback = 0.4) {
  if (source === "title") return 1.0;
  if (source === "tags" || source === "hashtag") return 0.6;
  if (source === "video") return 0.8;
  return fallback;
}

async function computeVideoSignal(events) {
  const hits = (events || [])
    .filter((e) => !!e.videoId)
    .map((e) => ({
      videoId: e.videoId,
      w: e.weight ?? e.tfidf ?? sourceWeight(e.source),
    }));
  if (!hits.length) return 0;

  const ids = [...new Set(hits.map((h) => h.videoId))];
  const metrics = await VideoMetrics.find(
    { videoId: { $in: ids } },
    { videoId: 1, VSR: 1, rel_perf: 1, velocity: 1, age_hours: 1 }
  ).lean();

  const byId = new Map(metrics.map((m) => [m.videoId, m]));
  let acc = 0,
    wsum = 0;
  for (const h of hits) {
    const m = byId.get(h.videoId);
    if (!m) continue;
    const freshness = Math.exp(-FRESH_LAMBDA * (m.age_hours || 0));
    const vs =
      W_VSR * logNorm(m.VSR) +
      W_REL * logNorm(m.rel_perf) +
      W_VEL * logNorm(m.velocity);
    const w = h.w * freshness;
    acc += vs * w;
    wsum += w;
  }
  return wsum ? acc / wsum : 0;
}

async function rescoreOneKeyword(kw, since) {
  // 최근 이벤트 모으기 (이 키워드의 fingerprint 기준)
  const evs = await KeywordEvent.find(
    { seenAt: { $gte: since }, fingerprint: kw.fingerprint }, // <-- KeywordEvent에 fingerprint가 저장돼 있다면 권장
    { source: 1, videoId: 1, weight: 1, tfidf: 1, seenAt: 1 }
  )
    .lean()
    .catch(() => []); // 만약 fingerprint 필드가 없다면 텍스트 매칭으로 교체하세요.

  // (대안) 텍스트 매칭이 필요하다면 아래처럼 사용:
  // const evs = await KeywordEvent.find(
  //   { seenAt: { $gte: since }, text: kw.text },
  //   { source:1, videoId:1, weight:1, tfidf:1, seenAt:1 }
  // ).lean();

  // source별 카운트 & 총합
  const srcCounts = {
    comment: 0,
    title: 0,
    hashtag: 0,
    desc: 0,
    suggest: 0,
    chips: 0,
    video: 0,
  };
  for (const e of evs)
    if (e?.source && e.source in srcCounts) srcCounts[e.source]++;

  const sourceCount = evs.length;
  const base = logNorm(
    Object.entries(srcCounts).reduce(
      (s, [k, v]) => s + (SOURCE_BIAS[k] || 0) * v,
      0
    ) +
      domainBoost(kw.domainTags || []) +
      Math.log1p(sourceCount) * 0.3
  );

  const videoSig = await computeVideoSignal(evs);
  const score = clamp01(
    ALPHA * (base - noisePenalty(kw.text || "")) + BETA * videoSig
  );

  // 업데이트 (업서트 아님, 충돌 없음)
  await Keyword.updateOne(
    { _id: kw._id },
    {
      $set: {
        seniorScore: score,
        sourceCount, // 최신 소스 수로 갱신(원치 않으면 이 라인 제거)
        // 필요시 base / videoSignal 보관 원하면 스키마에 필드 추가 후 $set 하세요.
      },
      $currentDate: { updatedAt: true },
    }
  );
  return { score, videoSig, sourceCount };
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

  // 재스코어 대상: 모든 키워드(또는 최근 수정/조회 상위)
  const keywords = await Keyword.find(
    {},
    { text: 1, fingerprint: 1, domainTags: 1 }
  )
    .sort({ updatedAt: -1 })
    .limit(BATCH_LIMIT)
    .lean();

  let ok = 0;
  for (const kw of keywords) {
    if (!kw?.fingerprint) continue;
    try {
      await rescoreOneKeyword(kw, since);
      ok++;
      if (ok % 200 === 0) await new Promise((r) => setTimeout(r, 50));
    } catch (e) {
      console.error("rescore fail", kw.fingerprint, e.message);
    }
  }

  console.log(`✅ rescore_keywords done. rescored=${ok}/${keywords.length}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("❌ rescore_keywords failed:", err);
  process.exit(1);
});

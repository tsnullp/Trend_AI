// jobs/merge_events.js
// ESM + videoSignal 결합 + fingerprint 기반 병합 (KeywordEvent, Keyword 단수 모델 사용)

import "dotenv/config";
import { connectMongo } from "../models/index.js";
import KeywordEvent from "../models/KeywordEvent.js";
import Keyword from "../models/Keyword.js";
import VideoMetrics from "../models/VideoMetrics.js";

// ====== ENV ======
const WINDOW_DAYS = Number(process.env.MERGE_WINDOW_DAYS || 60);

const ALPHA = Number(process.env.SCORE_ALPHA_KEYWORD || 0.5); // 키워드 신호 비중
const BETA = Number(process.env.SCORE_BETA_VIDEO || 0.5); // 영상 신호 비중

const W_VSR = Number(process.env.VIDEO_W_VSR || 0.45);
const W_REL = Number(process.env.VIDEO_W_REL || 0.35);
const W_VEL = Number(process.env.VIDEO_W_VEL || 0.2);
const FRESH_LAMBDA = Number(process.env.VIDEO_FRESHNESS_LAMBDA || 0.02);

// ====== 가중치/바이어스 ======
const SOURCE_BIAS = {
  comment: 0.1,
  title: 0.05,
  hashtag: -0.03,
  desc: 0.0,
  suggest: 0.02,
  chips: 0.02,
  video: 0.04,
};

// ====== 유틸 ======
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function logNorm(x, denom = 10) {
  if (x == null || !isFinite(x)) return 0;
  const y = Math.log1p(Math.max(0, x));
  return clamp01(y / denom);
}

// normalize / fingerprint — 프로젝트 규칙에 맞으면 교체
function normalizeText(t = "") {
  return String(t).toLowerCase().replace(/\s+/g, " ").trim();
}
function fingerprint(t = "") {
  // 글자/숫자만 남기는 간단 버전
  return String(t)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function domainTagsFromText(text) {
  const s = (text || "").toLowerCase();
  const tags = [];
  if (/(치매|혈압|당뇨|관절|요가|스트레칭|운동|낙상|골다공증)/.test(s))
    tags.push("health");
  if (/(연금|irp|퇴직연금|배당|채권|세금|상속|주택연금|역모기지)/.test(s))
    tags.push("finance");
  if (/(요리|정리|여행|취미|스마트폰|카카오톡|보이스피싱|생활)/.test(s))
    tags.push("lifestyle");
  if (/(복지|요양|장기요양|지자체|커뮤니티|사회|뉴스)/.test(s))
    tags.push("social");
  if (
    /(사연|실화|막장|썰|사이다|불륜|외도|황혼 이혼|가정불화|고부 갈등|시월드|유산 다툼|상속 분쟁|이웃 갈등|층간소음)/.test(
      s
    )
  )
    tags.push("story");
  return tags.length ? tags : ["other"];
}
function noisePenaltyFromText(text) {
  const s = text || "";
  let p = 0;
  if (/(구독|이벤트|할인|특가|무료|광고)/.test(s)) p += 0.05;
  if (/(https?:\/\/|www\.)/.test(s)) p += 0.05;
  if (/^[\d\-\s]{6,}$/.test(s)) p += 0.05;
  return p;
}

// ====== 영상 신호 계산 ======
async function computeVideoSignalFor(fp, events) {
  const hits = (events || [])
    .filter((e) => !!e.videoId)
    .map((e) => ({
      videoId: e.videoId,
      w:
        e.weight ??
        e.tfidf ??
        (e.source === "title"
          ? 1.0
          : e.source === "hashtag"
          ? 0.6
          : e.source === "video"
          ? 0.8
          : 0.4),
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

// ====== 키워드 baseScore 계산 ======
function computeKeywordBaseScore(
  srcCounts = {},
  sourceCount = 0,
  domainTags = []
) {
  const biasSum = Object.entries(srcCounts).reduce(
    (s, [k, v]) => s + (SOURCE_BIAS[k] || 0) * v,
    0
  );
  let domainBoost = 0;
  if (domainTags.includes("health")) domainBoost += 0.05;
  if (domainTags.includes("finance")) domainBoost += 0.04;
  if (domainTags.includes("lifestyle")) domainBoost += 0.02;
  if (domainTags.includes("social")) domainBoost += 0.02;
  if (domainTags.includes("story")) domainBoost += 0.02;
  const cntBoost = Math.log1p(sourceCount || 0) * 0.3;
  return logNorm(biasSum + domainBoost + cntBoost);
}

// ====== 메인 ======
async function main() {
  await connectMongo(process.env.MONGO_URI);

  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

  // 1) 기간 내 keyword_events 로드 → JS에서 그룹핑
  const cursor = KeywordEvent.find(
    { seenAt: { $gte: since } },
    { text: 1, source: 1, seenAt: 1, videoId: 1, weight: 1, tfidf: 1 }
  )
    .lean()
    .cursor();

  // fp → 집계 버킷
  const buckets = new Map();

  for await (const ev of cursor) {
    const normText = normalizeText(ev.text || "");
    if (!normText) continue;

    const fp = fingerprint(normText);
    if (!fp) continue;

    let b = buckets.get(fp);
    if (!b) {
      b = {
        fingerprint: fp,
        text: normText, // 대표 텍스트(더 긴 쪽 유지)
        lastSeen: ev.seenAt || new Date(),
        sourceCount: 0,
        srcCounts: {
          comment: 0,
          title: 0,
          hashtag: 0,
          desc: 0,
          suggest: 0,
          chips: 0,
          video: 0,
        },
        events: [],
      };
      buckets.set(fp, b);
    }

    b.text = b.text?.length >= normText.length ? b.text : normText;
    b.lastSeen =
      b.lastSeen && ev.seenAt && b.lastSeen > ev.seenAt
        ? b.lastSeen
        : ev.seenAt || b.lastSeen;
    b.sourceCount += 1;
    if (
      ev.source &&
      Object.prototype.hasOwnProperty.call(b.srcCounts, ev.source)
    ) {
      b.srcCounts[ev.source] += 1;
    }

    b.events.push({
      videoId: ev.videoId,
      source: ev.source,
      weight: ev.weight,
      tfidf: ev.tfidf,
      seenAt: ev.seenAt,
    });
  }

  // 2) 각 fp 버킷에 대해 점수 계산 → keywords upsert
  let upserts = 0;

  for (const [, g] of buckets) {
    const domainTags = domainTagsFromText(g.text);
    const noisePenalty = noisePenaltyFromText(g.text);

    const baseScore = computeKeywordBaseScore(
      g.srcCounts,
      g.sourceCount,
      domainTags
    );
    const videoSignal = await computeVideoSignalFor(g.fingerprint, g.events);

    const seniorScore = clamp01(
      ALPHA * (baseScore - noisePenalty) + BETA * videoSignal
    );

    // strict 스키마 호환: 스키마에 있는 필드만 set
    // ⚠️ fingerprint는 유니크라 $setOnInsert 로만 지정 (중복 충돌 방지)
    await Keyword.updateOne(
      { fingerprint: g.fingerprint },
      {
        $setOnInsert: { fingerprint: g.fingerprint, createdAt: new Date() },
        $set: {
          text: g.text,
          domainTags,
          sourceCount: g.sourceCount || 0,
          seniorScore,
          lastSeen: g.lastSeen || new Date(),
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );

    upserts++;
  }

  console.log(`✅ merge_events done. keywords upserted/updated = ${upserts}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("❌ merge_events failed:", err);
  process.exit(1);
});

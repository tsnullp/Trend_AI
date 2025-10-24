// jobs/seed_governor.js
// ------------------------------------------------------------
// - seeds(status:'pending'|'active'|'paused') 상태 관리
// - type: 'channel' 과 'keyword' 각각 승격/휴면 기준 적용
// - 안전한 배치 처리 + 과도한 쓰기 방지
// ------------------------------------------------------------

import "dotenv/config";
import mongoose from "mongoose";
import { connectMongo } from "../models/index.js";
import Seed from "../models/Seed.js";
import Channel from "../models/Channel.js";
import Video from "../models/Video.js";
import Keyword from "../models/Keyword.js";
import VideoMetrics from "../models/VideoMetrics.js";

// ===== ENV (기본값은 보수적으로) =====
const NOW = Date.now();

// 공통
const BATCH_LIMIT = Number(process.env.GOV_BATCH_LIMIT || 200);

// 채널 승격 조건
const CH_RECENT_DAYS = Number(process.env.GOV_CH_RECENT_DAYS || 60); // 최근 업로드/성과 관찰 기간
const CH_MIN_RECENT_UPLOADS = Number(
  process.env.GOV_CH_MIN_RECENT_UPLOADS || 3
);
const CH_MIN_ACTIVE_RATIO = Number(process.env.GOV_CH_MIN_ACTIVE_RATIO || 0.4); // 최근 업로드 중 '활성' 비율
const CH_METRIC_VSR = Number(process.env.GOV_CH_METRIC_VSR || 1.0); // VSR 하한(구독자 대비)
const CH_METRIC_REL = Number(process.env.GOV_CH_METRIC_REL || 1.0); // 상대성과 하한
const CH_METRIC_VEL = Number(process.env.GOV_CH_METRIC_VEL || 0.0); // 속도 하한(선택)

// 키워드 승격 조건
const KW_WINDOW_DAYS = Number(process.env.GOV_KW_WINDOW_DAYS || 30);
const KW_MIN_SCORE = Number(process.env.GOV_KW_MIN_SCORE || 0.7);
const KW_MIN_EVENTS = Number(process.env.GOV_KW_MIN_EVENTS || 3);

// 휴면/정지 전환
const DORMANT_DAYS = Number(process.env.GOV_DORMANT_DAYS || 45); // 이 기간 동안 이벤트/업데이트 없으면 휴면
const HARD_STOP_DAYS = Number(process.env.GOV_HARD_STOP_DAYS || 120); // 장기 무활동이면 강제 paused

// ===== 유틸 =====
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// 채널: 최근 업로드/메트릭으로 '활성 업로드' 판정
async function channelIsPromotable(channelId) {
  const since = daysAgo(CH_RECENT_DAYS);

  // 1) 최근 업로드들
  const recentVideos = await Video.find(
    { channelId, publishedAt: { $gte: since } },
    { videoId: 1, publishedAt: 1 }
  )
    .sort({ publishedAt: -1 })
    .limit(30)
    .lean();

  if (recentVideos.length < CH_MIN_RECENT_UPLOADS) return false;

  // 2) 각 영상의 메트릭
  const ids = recentVideos.map((v) => v.videoId);
  const metrics = await VideoMetrics.find(
    { videoId: { $in: ids } },
    { videoId: 1, VSR: 1, rel_perf: 1, velocity: 1, updatedAt: 1 }
  ).lean();

  const byId = new Map(metrics.map((m) => [m.videoId, m]));
  let active = 0;
  for (const v of recentVideos) {
    const m = byId.get(v.videoId);
    if (!m) continue;
    const vsrOK = (m.VSR ?? 0) >= CH_METRIC_VSR;
    const relOK = (m.rel_perf ?? 0) >= CH_METRIC_REL;
    const velOK = (m.velocity ?? 0) >= CH_METRIC_VEL;
    if (vsrOK && relOK && velOK) active++;
  }
  const ratio = recentVideos.length ? active / recentVideos.length : 0;
  return ratio >= CH_MIN_ACTIVE_RATIO;
}

async function keywordIsPromotable(seed) {
  // seed는 type:'keyword'
  // 우선 fingerprint 매칭 → 없으면 text 정규화 후 텍스트 매칭
  const since = daysAgo(KW_WINDOW_DAYS);
  let kw = null;

  if (seed.fingerprint) {
    kw = await Keyword.findOne(
      { fingerprint: seed.fingerprint, lastSeen: { $gte: since } },
      { text: 1, seniorScore: 1, sourceCount: 1, lastSeen: 1 }
    ).lean();
  }
  if (!kw) {
    kw = await Keyword.findOne(
      { text: seed.text, lastSeen: { $gte: since } },
      { text: 1, seniorScore: 1, sourceCount: 1, lastSeen: 1 }
    ).lean();
  }
  if (!kw) return false;

  const scoreOK = (kw.seniorScore ?? 0) >= KW_MIN_SCORE;
  const cntOK = (kw.sourceCount ?? 0) >= KW_MIN_EVENTS;
  return scoreOK && cntOK;
}

async function markSeed(seed, status, reason = "") {
  await Seed.updateOne(
    { _id: seed._id },
    {
      $set: {
        status,
        lastEvaluatedAt: new Date(),
        updatedAt: new Date(),
        pausedReason: status === "paused" ? reason : undefined,
      },
    }
  );
}

// ===== 메인 =====
async function main() {
  await connectMongo(process.env.MONGO_URI);

  const sinceDormant = daysAgo(DORMANT_DAYS);
  const sinceHardStop = daysAgo(HARD_STOP_DAYS);

  let promoted = 0,
    paused = 0,
    reviewed = 0;

  // 1) PENDING → ACTIVE 승격 후보 (채널)
  const pendingChannels = await Seed.find(
    { status: "pending", type: "channel" },
    { text: 1, fingerprint: 1 }
  )
    .limit(BATCH_LIMIT)
    .lean();

  for (const s of pendingChannels) {
    reviewed++;
    const channelId = s.fingerprint || s.text; // 우리는 UC…를 fingerprint/text에 저장해왔음
    if (!channelId || !channelId.startsWith("UC")) continue;

    try {
      const ok = await channelIsPromotable(channelId);
      if (ok) {
        await markSeed(s, "active");
        promoted++;
        // 채널 문서에도 lastSeen 업데이트
        await Channel.updateOne(
          { channelId },
          { $set: { lastSeen: new Date(), updatedAt: new Date() } }
        );
      }
    } catch (e) {
      console.error(`channel evaluate fail ${channelId}:`, e.message);
    }
  }

  // 2) PENDING → ACTIVE 승격 후보 (키워드)
  const pendingKeywords = await Seed.find(
    { status: "pending", type: "keyword" },
    { text: 1, fingerprint: 1 }
  )
    .limit(BATCH_LIMIT)
    .lean();

  for (const s of pendingKeywords) {
    reviewed++;
    try {
      const ok = await keywordIsPromotable(s);
      if (ok) {
        await markSeed(s, "active");
        promoted++;
      }
    } catch (e) {
      console.error(`keyword evaluate fail "${s.text}":`, e.message);
    }
  }

  // 3) 장기 무활동 휴면 처리 (active → paused)
  // 기준: lastSeen/lastEvaluatedAt 둘 다 오래되었고, 관련 이벤트/업로드가 없음
  const actives = await Seed.find(
    { status: "active" },
    {
      _id: 1,
      type: 1,
      text: 1,
      fingerprint: 1,
      lastSeen: 1,
      lastEvaluatedAt: 1,
    }
  )
    .limit(BATCH_LIMIT)
    .lean();

  for (const s of actives) {
    reviewed++;

    const baseTime = s.lastSeen || s.lastEvaluatedAt;
    if (baseTime && baseTime >= sinceDormant) continue; // 최근에 본 흔적이 있으면 유지

    let hasRecent = false;
    try {
      if (s.type === "channel") {
        const channelId = s.fingerprint || s.text;
        if (channelId?.startsWith("UC")) {
          const v = await Video.findOne(
            { channelId, publishedAt: { $gte: sinceDormant } },
            { _id: 1 }
          ).lean();
          hasRecent = !!v;
        }
      } else if (s.type === "keyword") {
        const kw = await Keyword.findOne(
          {
            $or: [
              s.fingerprint ? { fingerprint: s.fingerprint } : { text: s.text },
            ],
            lastSeen: { $gte: sinceDormant },
          },
          { _id: 1 }
        ).lean();
        hasRecent = !!kw;
      }
    } catch (e) {
      hasRecent = false;
    }

    if (!hasRecent) {
      // 하드 스톱 임계 넘겼는지 메시지 구분
      const reason =
        (s.lastSeen || s.lastEvaluatedAt) &&
        (s.lastSeen || s.lastEvaluatedAt) < sinceHardStop
          ? `no activity ≥ ${HARD_STOP_DAYS}d`
          : `no activity ≥ ${DORMANT_DAYS}d`;
      await markSeed(s, "paused", reason);
      paused++;
    }
  }

  console.log(
    `✅ seed_governor done. reviewed=${reviewed}, promoted=${promoted}, paused=${paused}`
  );

  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ seed_governor failed:", e);
  process.exit(1);
});

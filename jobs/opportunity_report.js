// jobs/opportunity_report.js
import "dotenv/config";
import mongoose from "mongoose";

import Keyword from "../models/Keyword.js";
import KeywordEvent from "../models/KeywordEvent.js";
import VideoMetrics from "../models/VideoMetrics.js";

// ----- ENV -----
const OP_WINDOW_DAYS = Number(process.env.OP_WINDOW_DAYS || 14);
const OP_MIN_SCORE = Number(process.env.OP_MIN_SCORE || 0.6);
const OP_MIN_SRC = Number(process.env.OP_MIN_SRC || 3);
const OP_LIMIT = Number(process.env.OP_LIMIT || 10);
const OP_TZ = process.env.REPORT_TZ || "Asia/Seoul";

// ranking weights (re-using your video weights)
const ALPHA = Number(process.env.SCORE_ALPHA_KEYWORD || 0.5);
const BETA = Number(process.env.SCORE_BETA_VIDEO || 0.5);

const W_VSR = Number(process.env.VIDEO_W_VSR || 0.45);
const W_REL = Number(process.env.VIDEO_W_REL || 0.35);
const W_VEL = Number(process.env.VIDEO_W_VEL || 0.2);
const FRESH_LAMBDA = Number(process.env.VIDEO_FRESHNESS_LAMBDA || 0.02);

// ----- Small helpers -----
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function logNorm(x, denom = 10) {
  if (x == null || !isFinite(x)) return 0;
  const y = Math.log1p(Math.max(0, x));
  return clamp01(y / denom);
}
const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
function fmtDateKST(d = new Date()) {
  const z = new Intl.DateTimeFormat("ko-KR", {
    timeZone: OP_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(d)
    .reduce((o, p) => ((o[p.type] = p.value), o), {});
  return `${z.year}-${z.month}-${z.day}`;
}

// ----- Live videoSignal (no DB write) -----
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

// ----- Format & prompt helpers -----
function suggestFormat(domainTags = [], videoSignal = 0) {
  // 도메인별 기본 추천 + 신호가 강하면 슬라이드/보이스오버 쪽으로
  const has = (t) => domainTags?.includes(t);
  if (has("health"))
    return videoSignal > 0.4
      ? "AI 자막형 + 슬라이드 체크리스트"
      : "자막형 요약";
  if (has("finance"))
    return videoSignal > 0.4 ? "TTS 보이스오버 + 슬라이드" : "카드뉴스형 요약";
  if (has("lifestyle")) return "슬라이드 + 나레이션";
  if (has("social")) return "AI 뉴스요약 자막형";
  return "자막형 요약";
}

function buildTitlePrompt(k) {
  // 채널 클릭 유도형 타이틀 프롬프트 (한국어)
  return [
    `다음 키워드로 시니어 타깃 유튜브 영상 제목 5개를 제안해줘.`,
    `- 키워드: "${k.text}"`,
    `- 톤: 신뢰, 간결, 숫자/체크리스트 활용`,
    `- 포맷: ${k.suggestedFormat}`,
    `- 금지: 과장/낚시, 사람 이름`,
    `- 길이: 18자 내외`,
  ].join("\n");
}

// ----- Report model (inline) -----
import mongoosePkg from "mongoose";
const { Schema, model } = mongoosePkg;

const OpportunityReportSchema = new Schema(
  {
    date: { type: String, index: true, unique: true }, // YYYY-MM-DD
    generatedAt: Date,
    windowDays: Number,
    items: Array,
  },
  { collection: "reports_opportunities" }
);

const OpportunityReport = model("OpportunityReport", OpportunityReportSchema);

// ----- Main -----
async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const since = daysAgo(OP_WINDOW_DAYS);
  const todayKey = fmtDateKST(new Date());

  // 1) 후보 키워드  (기본 필터)
  const baseCandidates = await Keyword.find(
    {
      seniorScore: { $gte: OP_MIN_SCORE },
      sourceCount: { $gte: OP_MIN_SRC },
      lastSeen: { $gte: since }, // 최근 활동 있는 키워드 우선
    },
    {
      text: 1,
      fingerprint: 1,
      seniorScore: 1,
      sourceCount: 1,
      domainTags: 1,
      lastSeen: 1,
    }
  )
    .sort({ seniorScore: -1, sourceCount: -1 })
    .limit(OP_LIMIT * 8) // 넉넉히 뽑아두고 videoSignal로 좁힘
    .lean();

  // 2) 후보별 최근 이벤트 로딩 (fingerprint 기준)
  //    대량 N+1 방지: 한 번에 최근 이벤트를 읽어 Map으로 정리
  const fps = baseCandidates.map((k) => k.fingerprint).filter(Boolean);
  const eventsCursor = KeywordEvent.find(
    { fingerprint: { $in: fps }, seenAt: { $gte: since } },
    {
      fingerprint: 1,
      text: 1,
      source: 1,
      videoId: 1,
      weight: 1,
      tfidf: 1,
      seenAt: 1,
    }
  )
    .lean()
    .cursor();

  const evMap = new Map(); // fp -> events[]
  for await (const ev of eventsCursor) {
    const arr = evMap.get(ev.fingerprint) || [];
    arr.push(ev);
    evMap.set(ev.fingerprint, arr);
  }

  // 3) videoSignal 계산 + rankScore
  const enriched = [];
  for (const k of baseCandidates) {
    const evs = evMap.get(k.fingerprint) || [];
    const videoSignal = await computeVideoSignal(evs);
    const rankScore = ALPHA * Number(k.seniorScore || 0) + BETA * videoSignal;

    const suggestedFormat = suggestFormat(k.domainTags, videoSignal);
    const titlePrompt = buildTitlePrompt({ ...k, suggestedFormat });

    enriched.push({
      text: k.text,
      fingerprint: k.fingerprint,
      domainTags: k.domainTags || [],
      seniorScore: Number(k.seniorScore || 0),
      sourceCount: Number(k.sourceCount || 0),
      lastSeen: k.lastSeen || null,
      videoSignal,
      rankScore,
      suggestedFormat,
      titlePrompt,
    });
  }

  // 4) 정렬 후 Top N
  enriched.sort(
    (a, b) =>
      b.rankScore - a.rankScore ||
      b.seniorScore - a.seniorScore ||
      b.sourceCount - a.sourceCount
  );
  const top = enriched.slice(0, OP_LIMIT);

  // 5) 저장 (업서트) — 충돌 방지: 같은 필드 중복 지정 금지
  await OpportunityReport.updateOne(
    { date: todayKey },
    {
      $setOnInsert: { date: todayKey },
      $set: {
        windowDays: OP_WINDOW_DAYS,
        items: top,
      },
      $currentDate: { generatedAt: true },
    },
    { upsert: true }
  );

  console.log(
    `✅ opportunity_report done. date=${todayKey} items=${top.length}`
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("❌ opportunity_report failed:", err);
  process.exit(1);
});

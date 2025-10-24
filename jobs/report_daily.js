// jobs/report_daily.js
import "dotenv/config";
import mongoose from "mongoose";

import KeywordEvent from "../models/KeywordEvent.js";
import Keyword from "../models/Keyword.js";
import VideoMetrics from "../models/VideoMetrics.js";

// ---- 리포트 모델(없으면 내부에서 가볍게 정의) ----
import mongoosePkg from "mongoose";
const { Schema, model } = mongoosePkg;

const ReportDailySchema = new Schema(
  {
    date: { type: String, index: true, unique: true }, // YYYY-MM-DD
    generatedAt: Date,
    windowHours: Number,
    events_today_by_source: Object,
    keywords_top20: Array,
    video_signal_top_keywords: Array,
    domain_distribution: Array,
  },
  { collection: "reports_daily" }
);

const ReportDaily = model("ReportDaily", ReportDailySchema);

// ---- 환경변수 ----
const WINDOW_HOURS = Number(process.env.REPORT_WINDOW_HOURS || 24);
const VIDEO_TOP_LIMIT = Number(process.env.REPORT_VIDEO_TOP_LIMIT || 20);
const KEYWORD_TOP_LIMIT = Number(process.env.REPORT_KEYWORD_TOP_LIMIT || 20);
const DAILY_TZ = process.env.REPORT_TZ || "Asia/Seoul";

const W_VSR = Number(process.env.VIDEO_W_VSR || 0.45);
const W_REL = Number(process.env.VIDEO_W_REL || 0.35);
const W_VEL = Number(process.env.VIDEO_W_VEL || 0.2);
const FRESH_LAMBDA = Number(process.env.VIDEO_FRESHNESS_LAMBDA || 0.02);

// ---- 유틸 ----
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function logNorm(x, denom = 10) {
  if (x == null || !isFinite(x)) return 0;
  const y = Math.log1p(Math.max(0, x));
  return clamp01(y / denom);
}
function normalizeText(t = "") {
  return String(t).toLowerCase().replace(/\s+/g, " ").trim();
}
function fingerprint(t = "") {
  return String(t)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}
function fmtDateKST(d = new Date()) {
  // YYYY-MM-DD (KST 기준)
  const z = new Intl.DateTimeFormat("ko-KR", {
    timeZone: DAILY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(d)
    .reduce((o, p) => ((o[p.type] = p.value), o), {});
  return `${z.year}-${z.month}-${z.day}`;
}

// ---- 영상 신호(리포트용 실시간 계산) ----
async function computeVideoSignal(events) {
  const hits = (events || [])
    .filter((e) => !!e.videoId)
    .map((e) => ({
      videoId: e.videoId,
      w:
        e.weight ??
        e.tfidf ??
        (e.source === "title"
          ? 1.0
          : e.source === "tags" || e.source === "hashtag"
          ? 0.6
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

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const since = new Date(Date.now() - WINDOW_HOURS * 60 * 60 * 1000);
  const todayKey = fmtDateKST(new Date());

  // 1) 오늘 이벤트 소스 분포
  const eventsBySourceAgg = await KeywordEvent.aggregate([
    { $match: { seenAt: { $gte: since } } },
    { $group: { _id: "$source", n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]);

  const events_today_by_source = {};
  for (const r of eventsBySourceAgg) {
    events_today_by_source[r._id || "unknown"] = r.n;
  }

  // 2) keywords_top20 (최종 점수 기준)
  const keywordsTop = await Keyword.find(
    {},
    {
      text: 1,
      fingerprint: 1,
      seniorScore: 1,
      sourceCount: 1,
      domainTags: 1,
      updatedAt: 1,
    }
  )
    .sort({ seniorScore: -1, sourceCount: -1 })
    .limit(KEYWORD_TOP_LIMIT)
    .lean();

  // 3) video_signal_top_keywords (실시간 계산)
  //    - 최근 WINDOW_HOURS 동안의 KeywordEvent를 JS에서 fp 버킷으로 묶고
  //    - 각 버킷에 대해 videoSignal 계산
  const cursor = KeywordEvent.find(
    { seenAt: { $gte: since } },
    { text: 1, source: 1, seenAt: 1, videoId: 1, weight: 1, tfidf: 1 }
  )
    .lean()
    .cursor();

  const buckets = new Map(); // fp -> { text, events[], lastSeen, sourceCount }
  for await (const ev of cursor) {
    const norm = normalizeText(ev.text || "");
    if (!norm) continue;
    const fp = fingerprint(norm);
    if (!fp) continue;

    let b = buckets.get(fp);
    if (!b) {
      b = {
        fingerprint: fp,
        text: norm,
        events: [],
        lastSeen: ev.seenAt || new Date(),
        sourceCount: 0,
      };
      buckets.set(fp, b);
    }
    // 대표 텍스트는 더 긴 쪽 선택
    b.text = b.text?.length >= norm.length ? b.text : norm;
    b.lastSeen =
      b.lastSeen && ev.seenAt && b.lastSeen > ev.seenAt
        ? b.lastSeen
        : ev.seenAt || b.lastSeen;
    b.sourceCount += 1;
    b.events.push({
      videoId: ev.videoId,
      source: ev.source,
      weight: ev.weight,
      tfidf: ev.tfidf,
      seenAt: ev.seenAt,
    });
  }

  // 각 버킷에 대해 videoSignal 계산 (병렬 제한 소폭)
  const entries = [...buckets.values()];
  const videoSignals = [];
  for (let i = 0; i < entries.length; i += 50) {
    const batch = entries.slice(i, i + 50);
    // 병렬 처리
    const part = await Promise.all(
      batch.map(async (b) => {
        const vs = await computeVideoSignal(b.events);
        return {
          fingerprint: b.fingerprint,
          text: b.text,
          videoSignal: vs,
          sourceCount: b.sourceCount,
          lastSeen: b.lastSeen,
        };
      })
    );
    videoSignals.push(...part);
  }

  videoSignals.sort(
    (a, b) => b.videoSignal - a.videoSignal || b.sourceCount - a.sourceCount
  );
  const videoSignalTop = videoSignals.slice(0, VIDEO_TOP_LIMIT);

  // 4) domain 분포 (keywords 기준)
  const domainAgg = await Keyword.aggregate([
    { $unwind: { path: "$domainTags", preserveNullAndEmptyArrays: true } },
    { $group: { _id: "$domainTags", n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]);

  // 5) 리포트 저장 (업서트)
  const doc = {
    date: todayKey,
    generatedAt: new Date(),
    windowHours: WINDOW_HOURS,
    events_today_by_source,
    keywords_top20: keywordsTop.map((k) => ({
      text: k.text,
      fingerprint: k.fingerprint,
      seniorScore: k.seniorScore,
      sourceCount: k.sourceCount,
      domainTags: k.domainTags,
      updatedAt: k.updatedAt,
    })),
    video_signal_top_keywords: videoSignalTop.map((v) => ({
      text: v.text,
      fingerprint: v.fingerprint,
      videoSignal: v.videoSignal,
      sourceCount: v.sourceCount,
      lastSeen: v.lastSeen,
    })),
    domain_distribution: domainAgg.map((d) => ({
      tag: d._id || "other",
      count: d.n,
    })),
  };

  await ReportDaily.updateOne(
    { date: todayKey },
    {
      $setOnInsert: { date: todayKey },
      $set: {
        windowHours: doc.windowHours,
        events_today_by_source: doc.events_today_by_source,
        keywords_top20: doc.keywords_top20,
        video_signal_top_keywords: doc.video_signal_top_keywords,
        domain_distribution: doc.domain_distribution,
      },
      $currentDate: { generatedAt: true }, // ← 생성 시각/갱신 시각을 현재로
    },
    { upsert: true }
  );

  console.log(
    `✅ report_daily done. date=${todayKey} kw_top=${doc.keywords_top20.length} video_sig_top=${doc.video_signal_top_keywords.length}`
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("❌ report_daily failed:", err);
  process.exit(1);
});

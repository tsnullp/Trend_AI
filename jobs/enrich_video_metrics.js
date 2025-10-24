// jobs/enrich_video_metrics.js
import "dotenv/config";
import mongoose from "mongoose";
import Video from "../models/Video.js";
import Channel from "../models/Channel.js";
import VideoMetrics from "../models/VideoMetrics.js";

const TTL_DAYS = Number(process.env.VM_SNAPSHOT_TTL_DAYS || 7);
const RECENT_N = Number(process.env.VM_CHANNEL_RECENT_N || 20);
const K_SMOOTH = Number(process.env.VIDEO_VSR_SMOOTH_K || 5000);

const now = () => new Date();
const agoMs = (h) => Date.now() - h * 60 * 60 * 1000;

function pushSample(samples, views) {
  const ts = now();
  const arr = Array.isArray(samples) ? samples.slice() : [];
  arr.push({ ts, views });
  // 오래된 것(> TTL_DAYS) 제거
  const cutoff = Date.now() - TTL_DAYS * 24 * 60 * 60 * 1000;
  return arr.filter((s) => new Date(s.ts).getTime() >= cutoff);
}

/** 구간(시간 h) 동안의 조회수 증가량 = 최신뷰 - h시간 전(가장 가까운 샘플)의 뷰 */
function windowIncrease(samples, hours) {
  if (!samples || samples.length === 0) return 0;
  const latest = samples[samples.length - 1];
  const target = agoMs(hours);
  // h시간 이전 중 가장 가까운 샘플 찾기 (이항/역순 선형 탐색)
  let prev = samples[0];
  for (let i = samples.length - 1; i >= 0; i--) {
    const t = new Date(samples[i].ts).getTime();
    if (t <= target) {
      prev = samples[i];
      break;
    }
  }
  const inc = Number(latest.views || 0) - Number(prev.views || 0);
  return Math.max(0, inc);
}

async function computeChannelMedian48h(channelId) {
  // 같은 채널의 최근 N개 영상에서 views_48h 중앙값 계산
  const vids = await VideoMetrics.find(
    { channelId },
    { views_48h: 1, videoId: 1 }
  )
    .sort({ updatedAt: -1 })
    .limit(RECENT_N)
    .lean();

  const arr = vids.map((v) => Number(v.views_48h || 0)).filter((n) => n >= 0);
  if (arr.length === 0) return 1; // 0으로 나눔 방지
  arr.sort((a, b) => a - b);
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  // 1) 최근 업데이트된 영상들 위주로 가져오기 (너무 많으면 LIMIT 걸어도 OK)
  const candidates = await Video.find(
    {},
    { videoId: 1, channelId: 1, viewCount: 1, publishedAt: 1 }
  )
    .sort({ updatedAt: -1 })
    .limit(1000)
    .lean();

  let updated = 0;

  for (const v of candidates) {
    const { videoId, channelId, viewCount = 0, publishedAt } = v;
    if (!videoId) continue;

    // 채널 구독자수 확보
    let subs = 0;
    if (channelId) {
      const ch = await Channel.findOne(
        { channelId },
        { subscriberCount: 1 }
      ).lean();
      subs = Number(ch?.subscriberCount || 0);
    }

    // 2) 기존 metrics 문서 로드
    const m = await VideoMetrics.findOne({ videoId }, { samples: 1 }).lean();
    const samples = pushSample(m?.samples, Number(viewCount || 0));

    // 3) 윈도우 증가량 계산
    const views_6h = windowIncrease(samples, 6);
    const views_12h = windowIncrease(samples, 12);
    const views_24h = windowIncrease(samples, 24);
    const views_48h = windowIncrease(samples, 48);
    const views_7d = windowIncrease(samples, 24 * 7);

    // 4) 파생지표
    const ageHours = publishedAt
      ? (Date.now() - new Date(publishedAt).getTime()) / 36e5
      : 0;
    const velocity = (views_48h - views_24h) / 24.0;
    const VSR = views_48h / Math.max(subs || 0, K_SMOOTH);

    // 채널 중앙값 대비 상대성과
    let rel_perf = 1;
    if (channelId) {
      const median48 = await computeChannelMedian48h(channelId);
      rel_perf = median48 > 0 ? views_48h / median48 : 1;
    }

    // 5) 업서트
    await VideoMetrics.updateOne(
      { videoId },
      {
        $setOnInsert: {
          videoId,
          createdAt: now(),
        },
        $set: {
          channelId: channelId || null,
          subscriberCount: subs,
          views_6h,
          views_12h,
          views_24h,
          views_48h,
          views_7d,
          velocity,
          VSR,
          rel_perf,
          age_hours: ageHours,
          samples,
        },
        $currentDate: { updatedAt: true },
      },
      { upsert: true }
    );

    updated++;
    // 너무 빠른 폭주 방지
    if (updated % 100 === 0) await new Promise((r) => setTimeout(r, 100));
  }

  console.log(`✅ enrich_video_metrics done. updated=${updated}`);
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

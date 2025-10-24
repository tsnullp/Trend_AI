// jobs/enrich_videos_stats_light.js
import "dotenv/config";
import mongoose from "mongoose";
import fetch from "node-fetch";
import Video from "../models/Video.js";
import Channel from "../models/Channel.js";
import VideoMetrics from "../models/VideoMetrics.js";

const API = "https://www.googleapis.com/youtube/v3";
const API_KEY = process.env.YT_API_KEY;
const LIMIT = Number(process.env.VIDEO_STATS_UPDATE_LIMIT || 250);
const STALE_MIN = Number(process.env.VIDEO_STATS_STALE_MINUTES || 180);

if (!API_KEY) {
  console.error("❌ Missing YT_API_KEY");
  process.exit(1);
}

function chunk(arr, n = 50) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function yt(endpoint, params) {
  const url = new URL(`${API}/${endpoint}`);
  params.key = API_KEY;
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube API error: ${res.status} ${text}`);
  }
  return res.json();
}

async function pickStaleVideoIds() {
  // viewCount가 비어있거나(updatedAt 오래됨)한 것 우선
  const cutoff = new Date(Date.now() - STALE_MIN * 60 * 1000);
  const query = {
    $or: [
      { needsStats: true },
      { viewCount: { $exists: false } },
      { updatedAt: { $lt: cutoff } },
    ],
  };
  const vids = await Video.find(query, { videoId: 1, channelId: 1 })
    .sort({ updatedAt: 1 })
    .limit(LIMIT)
    .lean();
  return vids;
}

async function updateStatsBatch(ids) {
  // 비용: 50개 묶음당 1유닛
  const resp = await yt("videos", {
    part: "statistics,snippet", // snippet은 title 변경/삭제/비공개 감지용(선택)
    id: ids.join(","),
  });

  let updated = 0;
  for (const v of resp.items || []) {
    const videoId = v.id;
    const stats = v.statistics || {};
    const title = v.snippet?.title ?? undefined; // 제목 변경 감지용
    const description = v.snippet?.description ?? undefined;
    const tags = Array.isArray(v.snippet?.tags) ? v.snippet.tags : undefined;
    const publishedAt = v.snippet?.publishedAt
      ? new Date(v.snippet.publishedAt)
      : undefined;

    const viewCount = Number(stats.viewCount || 0);
    const likeCount = Number(stats.likeCount || 0);
    const commentCount = Number(stats.commentCount || 0);

    await Video.updateOne(
      { videoId },
      {
        $set: {
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(publishedAt ? { publishedAt } : {}),
          viewCount,
          likeCount,
          commentCount,
          lastSeen: new Date(),
          updatedAt: new Date(),
        },
        $unset: { needsStats: "" },
      }
    );
    updated++;
  }
  return updated;
}

async function ensureMinimalMetrics(docs) {
  // 다음 스텝(enrich_video_metrics)에서 쓰기 좋도록 최소 메트릭 문서 보장
  for (const d of docs) {
    const { videoId, channelId } = d;
    if (!videoId) continue;

    // 채널 구독자수(있으면) 복사 → VSR 계산용
    let subs = 0;
    if (channelId) {
      const ch = await Channel.findOne(
        { channelId },
        { subscriberCount: 1 }
      ).lean();
      subs = Number(ch?.subscriberCount || 0);
    }

    await VideoMetrics.updateOne(
      { videoId },
      {
        $setOnInsert: {
          videoId,
          channelId: channelId || null,
          createdAt: new Date(),
        },
        $set: { subscriberCount: subs },
        $currentDate: { updatedAt: true },
      },
      { upsert: true }
    );
  }
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const stale = await pickStaleVideoIds();
  if (!stale.length) {
    console.log(
      "ℹ️ No stale videos to update. (reduce STALE_MIN or increase LIMIT)"
    );
    await mongoose.disconnect();
    return;
  }

  // VideoMetrics 최소 문서 업서트
  await ensureMinimalMetrics(stale);

  const batches = chunk(
    stale.map((v) => v.videoId),
    50
  );
  let total = 0;

  for (const ids of batches) {
    try {
      const n = await updateStatsBatch(ids);
      total += n;
      // 쿨다운(레이트리밋 보호)
      await new Promise((r) => setTimeout(r, 250));
    } catch (e) {
      console.error("Batch failed:", e.message);
    }
  }

  console.log(
    `✅ enrich_videos_stats_light done. updated=${total}, batches=${batches.length}`
  );
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

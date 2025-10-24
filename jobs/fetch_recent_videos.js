// jobs/fetch_recent_videos.js
import "dotenv/config";
import mongoose from "mongoose";
import fetch from "node-fetch";
import Seeds from "../models/Seed.js";
import Video from "../models/Video.js";
import Channel from "../models/Channel.js";

const API = "https://www.googleapis.com/youtube/v3";
const API_KEY = process.env.YT_API_KEY;
const REGION = process.env.REGION || "KR";
const PER_SEED = Number(process.env.FETCH_RECENT_VIDEOS_PER_SEED || 20);
const DAYS = Number(process.env.FETCH_RECENT_VIDEOS_DAYS || 7);

if (!API_KEY) {
  console.error("❌ Missing YT_API_KEY");
  process.exit(1);
}

const isoDaysAgo = (n) =>
  new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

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

async function searchVideosBySeed(seedText) {
  // 1) search.list (id만 뽑기)
  const publishedAfter = isoDaysAgo(DAYS);
  const search = await yt("search", {
    part: "id",
    q: seedText,
    regionCode: REGION,
    type: "video",
    order: "date",
    maxResults: Math.min(PER_SEED, 50),
    publishedAfter,
  });

  const ids = (search.items || [])
    .map((i) => i.id && i.id.videoId)
    .filter(Boolean);

  if (!ids.length) return [];

  // 2) videos.list (snippet,statistics)
  const details = await yt("videos", {
    part: "snippet,statistics,contentDetails",
    id: ids.join(","),
  });

  return (details.items || []).map((v) => ({
    videoId: v.id,
    channelId: v.snippet?.channelId,
    title: v.snippet?.title || "",
    description: v.snippet?.description || "",
    tags: v.snippet?.tags || [],
    thumbnails: v.snippet?.thumbnails || {},
    publishedAt: v.snippet?.publishedAt
      ? new Date(v.snippet.publishedAt)
      : null,
    viewCount: Number(v.statistics?.viewCount || 0),
    likeCount: Number(v.statistics?.likeCount || 0),
    commentCount: Number(v.statistics?.commentCount || 0),
  }));
}

async function upsertVideo(doc) {
  await Video.updateOne(
    { videoId: doc.videoId },
    {
      $setOnInsert: {
        createdAt: new Date(),
      },
      $set: {
        channelId: doc.channelId,
        title: doc.title,
        description: doc.description,
        tags: doc.tags,
        thumbnails: doc.thumbnails,
        publishedAt: doc.publishedAt,
        viewCount: doc.viewCount,
        likeCount: doc.likeCount,
        commentCount: doc.commentCount,
        lastSeen: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true }
  );
}

async function upsertChannelSeed(channelId, channelTitle = "") {
  // channels 컬렉션에 최소 정보 업서트 (stats는 다음 잡에서 채움)
  await Channel.updateOne(
    { channelId },
    {
      $setOnInsert: { createdAt: new Date(), title: channelTitle },
      $set: { lastSeen: new Date(), updatedAt: new Date() },
    },
    { upsert: true }
  );
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  // active 시드 중 최근에 안 돌린 순으로 소량만
  const seeds = await Seeds.find({ status: "active" })
    .sort({ lastSeen: 1 })
    .limit(20);

  let totalVideos = 0;
  const channelSet = new Set();

  for (const s of seeds) {
    try {
      const vids = await searchVideosBySeed(s.text);
      for (const v of vids) {
        await upsertVideo(v);
        if (v.channelId) channelSet.add(v.channelId);
      }
      // 시드 lastSeen 갱신
      await Seeds.updateOne({ _id: s._id }, { $set: { lastSeen: new Date() } });
      totalVideos += vids.length;
      console.log(`🌱 [${s.text}] videos: ${vids.length}`);
    } catch (e) {
      console.error(`Seed "${s.text}" failed:`, e.message);
    }
  }

  // 채널 최소 업서트(통계는 다음 잡)
  for (const ch of channelSet) {
    await upsertChannelSeed(ch);
  }

  console.log(
    `✅ fetch_recent_videos done. videos=${totalVideos}, channels=${channelSet.size}`
  );
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

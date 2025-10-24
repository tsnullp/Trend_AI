// jobs/fetch_channel_stats.js
import "dotenv/config";
import mongoose from "mongoose";
import fetch from "node-fetch";
import Channel from "../models/Channel.js";

const API = "https://www.googleapis.com/youtube/v3";
const API_KEY = process.env.YT_API_KEY;
const REFRESH_HOURS = Number(process.env.CHANNEL_STATS_REFRESH_HOURS || 24);

if (!API_KEY) {
  console.error("❌ Missing YT_API_KEY");
  process.exit(1);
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

function chunk(arr, n = 50) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function updateChannels(ids) {
  const resp = await yt("channels", {
    part: "snippet,statistics",
    id: ids.join(","),
  });

  let updated = 0;
  for (const c of resp.items || []) {
    const channelId = c.id;
    const title = c.snippet?.title || "";
    const customUrl = c.snippet?.customUrl || "";
    const thumbnails = c.snippet?.thumbnails || {};
    const country = c.snippet?.country || "";
    const subs = Number(c.statistics?.subscriberCount || 0);

    await Channel.updateOne(
      { channelId },
      {
        $setOnInsert: { createdAt: new Date() },
        $set: {
          title,
          customUrl,
          thumbnails,
          country,
          subscriberCount: subs,
          lastSeen: new Date(),
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );
    updated++;
  }
  return updated;
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  // 최근 REFRESH_HOURS 동안 갱신 안 된 채널
  const cutoff = new Date(Date.now() - REFRESH_HOURS * 60 * 60 * 1000);
  const channels = await Channel.find({
    $or: [
      { updatedAt: { $lt: cutoff } },
      { subscriberCount: { $exists: false } },
    ],
  })
    .sort({ updatedAt: 1 })
    .limit(500); // 50개 배치 * 10회

  const ids = channels.map((c) => c.channelId);
  const batches = chunk(ids, 50);
  let total = 0;

  for (const ids50 of batches) {
    try {
      const n = await updateChannels(ids50);
      total += n;
      // 간단한 쿨다운(쿼터/레이트리밋 보호)
      await new Promise((r) => setTimeout(r, 300));
    } catch (e) {
      console.error("Batch failed:", e.message);
    }
  }

  console.log(`✅ fetch_channel_stats done. updated=${total}`);
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

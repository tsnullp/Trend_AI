// jobs/resolve_channel_ids.js (ESM)
import "dotenv/config";
import mongoose from "mongoose";
import Seed from "../models/Seed.js";
import Channel from "../models/Channel.js";

const API_KEY = process.env.YT_API_KEY;
if (!API_KEY) {
  console.error("❌ YOUTUBE_API_KEY가 없습니다. .env에 추가하세요.");
  process.exit(1);
}

async function ytGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`YouTube API ${res.status} ${await res.text()}`);
  return res.json();
}

async function upsertFromHandle(handle) {
  // https://www.googleapis.com/youtube/v3/channels?part=id,snippet&forHandle=@xxxx&key=API_KEY
  const base = "https://www.googleapis.com/youtube/v3/channels";
  const url = `${base}?part=id,snippet&forHandle=${encodeURIComponent(
    handle
  )}&key=${API_KEY}`;
  const data = await ytGet(url);
  const item = data.items?.[0];
  if (!item?.id) return null;

  await Channel.updateOne(
    { channelId: item.id },
    {
      $setOnInsert: { channelId: item.id, createdAt: new Date() },
      $set: {
        handle,
        title: item.snippet?.title,
        description: item.snippet?.description,
        thumbnails: item.snippet?.thumbnails,
        resolvedFrom: "handle",
        lastResolvedAt: new Date(),
      },
      $currentDate: { updatedAt: true },
    },
    { upsert: true }
  );
  return item.id;
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  // 1) @로 시작하는 시드만 대상, 이미 채널로 등록된 handle은 스킵
  const seeds = await Seed.find(
    { status: "active", text: { $regex: /^@/ } },
    { text: 1 }
  ).lean();

  // 이미 매핑된 핸들 모음
  const existing = await Channel.find({}, { handle: 1 }).lean();
  const existingHandles = new Set(
    existing.map((c) => c.handle).filter(Boolean)
  );

  let scanned = 0,
    upserted = 0,
    skipped = 0,
    failed = 0;

  for (const s of seeds) {
    const handle = String(s.text || "").trim();
    scanned++;
    if (!handle.startsWith("@")) {
      skipped++;
      continue;
    }
    if (existingHandles.has(handle)) {
      skipped++;
      continue;
    }

    try {
      const id = await upsertFromHandle(handle);
      if (id) {
        upserted++;
        existingHandles.add(handle);
      } else {
        failed++;
      }
      // 아주 소량이므로 딜레이 불필요. (대량이면 100~200ms 슬립)
    } catch (e) {
      console.warn(`⚠️ ${handle} 해석 실패: ${e.message}`);
      failed++;
    }
  }

  console.log(
    `✅ resolve_channel_ids done. scanned=${scanned}, upserted=${upserted}, skipped=${skipped}, failed=${failed}`
  );
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ resolve_channel_ids failed:", e);
  process.exit(1);
});

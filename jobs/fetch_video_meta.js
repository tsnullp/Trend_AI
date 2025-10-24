// /jobs/fetch_video_meta.js
import "dotenv/config.js";
import { connectMongo } from "../models/index.js";
import Seed from "../models/Seed.js";
import KeywordEvent from "../models/KeywordEvent.js";
import { ytSearchIds, ytVideosMeta } from "../lib/youtubeApi.js";
import { throttleRpm, sleep } from "../lib/throttle.js";
import { makeEventHash } from "../lib/eventHash.js";
import { sanitizeForEvent } from "../lib/noise.js";

const LANG = process.env.LANG || "ko";
const REGION = process.env.REGION || "KR";
const MAX = Number(process.env.YT_SEARCH_MAX || 10);
const RPM = Number(process.env.THROTTLE_META_RPM || 10);

// 안전 스로틀
const throttledSearch = await throttleRpm(ytSearchIds, RPM);
const throttledVideos = await throttleRpm(ytVideosMeta, RPM);

async function saveMetaEvents(seed, metas) {
  if (!metas?.length) return { title: 0, desc: 0, hashtag: 0, total: 0 };
  const now = new Date();
  let cTitle = 0,
    cDesc = 0,
    cHash = 0,
    total = 0;

  for (const m of metas) {
    const ref = { videoId: m.videoId, channelId: m.channelId };

    if (m.title) {
      const s = sanitizeForEvent(m.title, "title");
      if (s.ok) {
        const eventHash = makeEventHash({
          text: s.text,
          source: "title",
          seedId: seed._id,
          videoId: m.videoId,
        });
        const doc = {
          text: s.text,
          source: "title",
          seedId: seed._id,
          ref,
          lang: LANG,
          region: REGION,
          seenAt: now,
          eventHash,
        };
        const r = await KeywordEvent.updateOne(
          { eventHash },
          { $setOnInsert: doc },
          { upsert: true }
        );
        if (r.upsertedCount === 1) {
          cTitle++;
          total++;
        }
      }
    }

    if (m.desc) {
      const s = sanitizeForEvent(m.desc, "desc");
      if (s.ok) {
        const eventHash = makeEventHash({
          text: s.text,
          source: "desc",
          seedId: seed._id,
          videoId: m.videoId,
        });
        const doc = {
          text: s.text,
          source: "desc",
          seedId: seed._id,
          ref,
          lang: LANG,
          region: REGION,
          seenAt: now,
          eventHash,
        };
        const r = await KeywordEvent.updateOne(
          { eventHash },
          { $setOnInsert: doc },
          { upsert: true }
        );
        if (r.upsertedCount === 1) {
          cDesc++;
          total++;
        }
      }
    }

    for (const t of (m.tags || []).slice(0, 20)) {
      const s = sanitizeForEvent(t, "hashtag");
      if (!s.ok) continue;
      const eventHash = makeEventHash({
        text: s.text,
        source: "hashtag",
        seedId: seed._id,
        videoId: m.videoId,
      });
      const doc = {
        text: s.text,
        source: "hashtag",
        seedId: seed._id,
        ref,
        lang: LANG,
        region: REGION,
        seenAt: now,
        eventHash,
      };
      const r = await KeywordEvent.updateOne(
        { eventHash },
        { $setOnInsert: doc },
        { upsert: true }
      );
      if (r.upsertedCount === 1) {
        cHash++;
        total++;
      }
    }
  }
  return { title: cTitle, desc: cDesc, hashtag: cHash, total };
}

async function main() {
  await connectMongo(process.env.MONGO_URI);
  const filter = process.env.FILTER_SEED_TEXT
    ? { status: "active", text: process.env.FILTER_SEED_TEXT }
    : { status: "active" };

  const seeds = await Seed.find(filter)
    .sort({ priority: 1, lastSeen: -1 })
    .lean();
  console.log(`[fetch_video_meta] active seeds=${seeds.length}`);

  let cTitle = 0,
    cDesc = 0,
    cHash = 0,
    total = 0;

  for (const seed of seeds) {
    try {
      const ids = await throttledSearch(seed.text, Math.min(50, MAX)); // 검색
      // 50개 단위로 videos API 호출(분할)
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        const metas = await throttledVideos(chunk);
        const r = await saveMetaEvents(seed, metas);
        cTitle += r.title;
        cDesc += r.desc;
        cHash += r.hashtag;
        total += r.total || 0;
        await sleep(200); // 살짝 지터
      }
      await Seed.updateOne(
        { _id: seed._id },
        { $set: { lastSeen: new Date() } }
      );
    } catch (e) {
      console.error("[fetch_video_meta] seed fail", seed.text, e.message);
    }
  }

  console.log(
    `[fetch_video_meta] inserted title=${cTitle}, desc=${cDesc}, hashtag=${cHash}, total=${total}`
  );
  process.exit(0);
}

await main();

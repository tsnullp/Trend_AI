// /jobs/fetch_comments.js
import "dotenv/config.js";
import { connectMongo } from "../models/index.js";
import Seed from "../models/Seed.js";
import KeywordEvent from "../models/KeywordEvent.js";
import { ytSearchIds } from "../lib/youtubeApi.js";
import { ytFetchComments } from "../lib/youtubeComments.js";
import { throttleRpm, sleep } from "../lib/throttle.js";
import { makeEventHash } from "../lib/eventHash.js";
import { sanitizeForEvent } from "../lib/noise.js";

const LANG = process.env.LANG || "ko";
const REGION = process.env.REGION || "KR";
const MAX_VIDS = Number(process.env.YT_SEARCH_MAX || 10);
const MAX_COMMENTS = Number(process.env.YT_COMMENT_MAX || 20);

const RPM_META = Number(process.env.THROTTLE_META_RPM || 10);
const RPM_COMMENT = Number(process.env.THROTTLE_COMMENT_RPM || 5);

const throttledSearch = await throttleRpm(ytSearchIds, RPM_META);
const throttledComments = await throttleRpm(ytFetchComments, RPM_COMMENT);

async function saveCommentEvents(seed, videoId, comments) {
  const now = new Date();
  let inserted = 0;
  for (const c of comments.slice(0, MAX_COMMENTS)) {
    const s = sanitizeForEvent(c.text, "comment");
    if (!s.ok) continue;

    const eventHash = makeEventHash({
      text: s.text,
      source: "comment",
      seedId: seed._id,
      videoId,
    });
    const doc = {
      text: s.text,
      source: "comment",
      seedId: seed._id,
      ref: { videoId },
      lang: LANG,
      region: REGION,
      seenAt: now,
      eventHash,
    };
    const res = await KeywordEvent.updateOne(
      { eventHash },
      { $setOnInsert: doc },
      { upsert: true }
    );
    if (res.upsertedCount === 1) inserted++;
  }
  return inserted;
}

async function main() {
  await connectMongo(process.env.MONGO_URI);

  const filter = process.env.FILTER_SEED_TEXT
    ? { status: "active", text: process.env.FILTER_SEED_TEXT }
    : { status: "active" };

  const seeds = await Seed.find(filter)
    .sort({ priority: 1, lastSeen: -1 })
    .lean();
  console.log(`[fetch_comments] active seeds=${seeds.length}`);

  let total = 0;

  for (const seed of seeds) {
    try {
      const ids = await throttledSearch(seed.text, Math.min(50, MAX_VIDS));
      for (const vid of ids) {
        const cs = await throttledComments(vid, MAX_COMMENTS);
        total += await saveCommentEvents(seed, vid, cs);
        await sleep(200);
      }
      await Seed.updateOne(
        { _id: seed._id },
        { $set: { lastSeen: new Date() } }
      );
    } catch (e) {
      console.error("[fetch_comments] seed fail", seed.text, e.message);
    }
  }

  console.log(`[fetch_comments] inserted comments=${total}`);
  process.exit(0);
}

await main();

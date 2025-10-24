// /jobs/fetch_autocomplete.js
import "dotenv/config.js";
import { connectMongo } from "../models/index.js";
import Seed from "../models/Seed.js";
import KeywordEvent from "../models/KeywordEvent.js";
import { ytSuggest } from "../lib/ytSuggest.js";
import { throttleRpm } from "../lib/throttle.js";
import { makeEventHash } from "../lib/eventHash.js";
import { sanitizeForEvent } from "../lib/noise.js";

const RPM_SUG = Number(process.env.THROTTLE_AUTOCOMPLETE_RPM || 30);
const RPM_CHIPS = Number(process.env.THROTTLE_CHIPS_RPM || 20);
const LANG = process.env.LANG || "ko";
const REGION = process.env.REGION || "KR";

// 스로틀 래핑
const throttledSuggest = await throttleRpm(ytSuggest, RPM_SUG);
const throttledChips = await throttleRpm(ytSuggest, RPM_CHIPS);

async function saveEvents(seed, list, source) {
  if (!Array.isArray(list) || list.length === 0) return 0;
  const now = new Date();
  let inserted = 0;

  for (const raw of list.slice(0, 20)) {
    const s = sanitizeForEvent(raw, source);
    if (!s.ok) {
      // 필요하면: console.log(`[noise:${source}] skip ${s.reason} | ${raw}`);
      continue;
    }
    const eventHash = makeEventHash({ text: s.text, source, seedId: seed._id });
    const doc = {
      text: s.text,
      source,
      seedId: seed._id,
      ref: {},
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

  // seeds 조회 부분을 이렇게 수정
  const filter = process.env.FILTER_SEED_TEXT
    ? { status: "active", text: process.env.FILTER_SEED_TEXT }
    : { status: "active" };

  // 활성 시드만
  const seeds = await Seed.find(filter)
    .sort({ priority: 1, lastSeen: -1 })
    .lean();
  console.log(`[fetch_autocomplete] active seeds=${seeds.length}`);

  let total1 = 0,
    total2 = 0;

  for (const seed of seeds) {
    try {
      // 1차: 시드 → 자동완성
      const s1 = await throttledSuggest(seed.text);
      total1 += await saveEvents(seed, s1, "suggest");

      // 2차: 1차 제안어 일부를 다시 → 자동완성 (칩 유사 확장)
      const fanout = s1.slice(0, 5); // 확장 폭 제한(안전)
      for (const q of fanout) {
        const s2 = await throttledChips(q);
        total2 += await saveEvents(seed, s2, "chips");
      }

      // seed lastSeen 갱신
      await Seed.updateOne(
        { _id: seed._id },
        { $set: { lastSeen: new Date() } }
      );
    } catch (e) {
      console.error("[fetch_autocomplete] seed fail", seed.text, e.message);
    }
  }

  console.log(
    `[fetch_autocomplete] inserted suggest=${total1}, chips-like=${total2}`
  );
  process.exit(0);
}

await main();

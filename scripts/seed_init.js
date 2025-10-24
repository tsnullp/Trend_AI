import "dotenv/config.js";
import { connectMongo } from "../models/index.js";
import Seed from "../models/Seed.js";
import KeywordEvent from "../models/KeywordEvent.js";
import { generateFingerprint } from "../lib/fingerprint.js";

async function main() {
  await connectMongo(process.env.MONGO_URI);

  // 1) 시드 2~3개
  const seedTexts = ["고혈압", "치매", "연금"];
  const now = new Date();

  const seedDocs = [];
  for (const text of seedTexts) {
    const fp = generateFingerprint(text);
    const doc = await Seed.findOneAndUpdate(
      { fingerprint: fp },
      {
        $setOnInsert: {
          text,
          fingerprint: fp,
          domain: ["health"], // 연금은 finance지만 일단 단순화
          status: "active",
          firstSeen: now,
        },
        $set: { lastSeen: now },
      },
      { new: true, upsert: true }
    );
    seedDocs.push(doc);
  }

  // 고혈압 시드 하나 찾아서 이벤트 몇 개 생성
  const seed = seedDocs.find((s) => s.text === "고혈압");
  if (!seed) throw new Error("고혈압 시드가 없습니다");

  const events = [
    { text: "  고혈압 초기증상!! ", source: "suggest" },
    { text: "고혈압  초기  증상", source: "chips" },
    { text: "초기 증상 고혈압", source: "title" },
    { text: "고혈압초기 증상!!", source: "desc" },
  ].map((e) => ({
    ...e,
    seedId: seed._id,
    ref: { videoId: "demo123", url: "https://example.com" },
    lang: "ko",
    region: "KR",
    seenAt: new Date(),
  }));

  const inserted = await KeywordEvent.insertMany(events);
  console.log(
    `[seed_init] seeds=${seedDocs.length}, events=${inserted.length}`
  );

  process.exit(0);
}

await main();

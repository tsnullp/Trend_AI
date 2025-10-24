// jobs/seed_channels.js (ESM)
import "dotenv/config";
import mongoose from "mongoose";
import { sanitizeAndUpsertSeeds } from "../lib/seed_upsert.js";

// 예시: 환경변수나 파일에서 채널 핸들 목록을 읽어오는 부분을 구현하세요.
// 여기선 ENV 예시: SEED_CHANNEL_HANDLES='@채널1,@채널2,@channel3'
const RAW = (process.env.SEED_CHANNEL_HANDLES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  if (!RAW.length) {
    console.log("No channel handles provided (SEED_CHANNEL_HANDLES is empty).");
    await mongoose.disconnect();
    return;
  }

  const results = await sanitizeAndUpsertSeeds(RAW, {
    defaultStatus: "active",
  });
  const ok = results.filter((r) => r.ok && !r.skipped).length;
  const skipped = results.filter((r) => r.skipped).length;
  const errs = results.filter((r) => r.error);

  if (skipped) {
    const counts = results
      .filter((r) => r.skipped)
      .reduce((m, r) => ((m[r.reason] = (m[r.reason] || 0) + 1), m), {});
    console.log("Skipped (reasons):", counts);
  }
  if (errs.length) {
    console.warn("Errors:", errs.slice(0, 3));
  }
  console.log(`✅ seed_channels done. upserted=${ok}, skipped=${skipped}`);
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ seed_channels failed:", e);
  process.exit(1);
});

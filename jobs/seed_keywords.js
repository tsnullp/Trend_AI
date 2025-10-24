// jobs/seed_keywords.js (ESM)
import "dotenv/config";
import mongoose from "mongoose";
import { sanitizeAndUpsertSeeds } from "../lib/seed_upsert.js";

// 예시: ENV로 키워드 전달
// SEED_KEYWORDS='치매 예방,연금,은퇴,기초연금,관절 통증'
const RAW = (process.env.SEED_KEYWORDS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  if (!RAW.length) {
    console.log("No keywords provided (SEED_KEYWORDS is empty).");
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
  console.log(`✅ seed_keywords done. upserted=${ok}, skipped=${skipped}`);
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ seed_keywords failed:", e);
  process.exit(1);
});

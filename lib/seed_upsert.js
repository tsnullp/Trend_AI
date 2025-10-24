// lib/seed_upsert.js (ESM)
import Seed from "../models/Seed.js";
import { validateSeed } from "./seed_rules.js";

export async function sanitizeAndUpsertSeed(
  rawText,
  { defaultStatus = "active", extra = {} } = {}
) {
  const v = validateSeed(rawText);
  if (!v.ok) {
    return { ok: false, skipped: true, reason: v.reason, input: rawText };
  }
  const text = v.text; // 핸들은 원형, 키워드는 정규화된 소문자
  await Seed.updateOne(
    { text },
    {
      $setOnInsert: { text, createdAt: new Date() },
      $set: { status: defaultStatus, ...extra },
      $currentDate: { updatedAt: true },
    },
    { upsert: true }
  );
  return { ok: true, skipped: false, kind: v.kind, text };
}

export async function sanitizeAndUpsertSeeds(rawList, opts) {
  const results = [];
  for (const raw of rawList) {
    try {
      const r = await sanitizeAndUpsertSeed(raw, opts);
      results.push(r);
    } catch (e) {
      results.push({ ok: false, error: e.message, input: raw });
    }
  }
  return results;
}

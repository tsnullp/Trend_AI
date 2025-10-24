// jobs/seed_sanitizer.js
import "dotenv/config";
import mongoose from "mongoose";
import Seed from "../models/Seed.js";
import Keyword from "../models/Keyword.js"; // 보강용(선택)

const MAX_TOKENS = 6; // 허용 공백 수 + 1
const MIN_LEN = 2;
const MAX_LEN = 20;

function normalizeSeedText(t = "") {
  return String(t)
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[|]+/g, " ")
    .replace(/[“”"']/g, "")
    .replace(/[(){}\[\]]/g, "")
    .replace(/\s{2,}/g, " ")
    .toLowerCase();
}
function isHandle(t = "") {
  return /^@[a-z0-9._-]{2,}$/i.test(t.trim());
}
function hasUrlOrAd(t = "") {
  return /(https?:\/\/|www\.|구독|이벤트|특가|할인)/i.test(t);
}
function tokenCount(t = "") {
  return t.trim() ? t.trim().split(/\s+/).length : 0;
}
function isSentenceLike(t = "") {
  return tokenCount(t) > MAX_TOKENS || /[:|]/.test(t);
}

function shouldKeepActive(raw = "") {
  const t = raw.trim();
  if (!t) return false;
  if (isHandle(t)) return true;
  const n = normalizeSeedText(t);
  if (hasUrlOrAd(n)) return false;
  const len = n.replace(/\s/g, "").length;
  if (len < MIN_LEN || len > MAX_LEN) return false;
  if (isSentenceLike(n)) return false;
  return true; // 짧은 키워드/구
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const seeds = await Seed.find(
    {},
    { text: 1, status: 1, seniorScore: 1, lastSeen: 1 }
  ).lean();

  // 1) 중복 제거(정규화 기준으로 하나만 유지)
  const seen = new Map(); // norm -> {text, idx}
  const actions = [];

  for (const s of seeds) {
    const norm = normalizeSeedText(s.text || "");
    if (!norm) {
      // 텍스트 비정상 → archived
      if (s.status !== "archived") {
        actions.push({ type: "archive", text: s.text });
      }
      continue;
    }
    if (!seen.has(norm)) {
      seen.set(norm, s);
      // 유효성 검사 → 상태 조정
      if (shouldKeepActive(s.text)) {
        if (s.status !== "active")
          actions.push({ type: "setActive", text: s.text });
      } else {
        // 문장/노이즈 → archived
        if (s.status !== "archived")
          actions.push({ type: "archive", text: s.text });
      }
    } else {
      // 중복 발견 → 낮은 우선순위를 archived
      actions.push({ type: "archive", text: s.text });
    }
  }

  // 2) 일괄 적용 (충돌 없는 update 패턴)
  let archived = 0,
    activated = 0;
  for (const a of actions) {
    if (a.type === "archive") {
      await Seed.updateOne(
        { text: a.text },
        { $set: { status: "archived" }, $currentDate: { updatedAt: true } }
      );
      archived++;
    } else if (a.type === "setActive") {
      await Seed.updateOne(
        { text: a.text },
        { $set: { status: "active" }, $currentDate: { updatedAt: true } }
      );
      activated++;
    }
  }

  console.log(
    `✅ seed_sanitizer done. archived=${archived}, re-activated=${activated}`
  );

  // (선택) 3) 보강: 상위 키워드에서 빈자리를 채워 active 시드 보강
  // 조건 예: seniorScore ≥ 0.65, sourceCount ≥ 3, 최근 30일 내 lastSeen
  const BACKFILL = process.env.SEED_BACKFILL === "true";
  if (BACKFILL) {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const top = await Keyword.find(
      {
        seniorScore: { $gte: 0.65 },
        sourceCount: { $gte: 3 },
        lastSeen: { $gte: since },
      },
      { text: 1, seniorScore: 1, lastSeen: 1 }
    )
      .sort({ seniorScore: -1, sourceCount: -1 })
      .limit(100)
      .lean();

    let upserts = 0;
    for (const k of top) {
      const t = (k.text || "").trim();
      if (!shouldKeepActive(t)) continue; // 길이/문장형 필터
      await Seed.updateOne(
        { text: t },
        {
          $setOnInsert: { text: t, createdAt: new Date() },
          $set: {
            status: "active",
            seniorScore: k.seniorScore,
            lastSeen: k.lastSeen || new Date(),
          },
          $currentDate: { updatedAt: true },
        },
        { upsert: true }
      );
      upserts++;
    }
    console.log(`↺ backfilled active seeds from keywords: upserts=${upserts}`);
  }

  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ seed_sanitizer failed:", e);
  process.exit(1);
});

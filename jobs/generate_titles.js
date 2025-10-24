// jobs/generate_titles.js
import "dotenv/config";
import mongoose from "mongoose";

// ===== Inline minimal models =====
import mongoosePkg from "mongoose";
const { Schema, model } = mongoosePkg;

const OppSchema = new Schema(
  {
    date: { type: String, index: true, unique: true },
    generatedAt: Date,
    windowDays: Number,
    items: Array,
  },
  { collection: "reports_opportunities" }
);
const OpportunityReport = model("OpportunityReport", OppSchema);

const TitlesSchema = new Schema(
  {
    date: { type: String, index: true, unique: true },
    generatedAt: Date,
    items: Array, // [{ fingerprint, text, titles: [..], from: 'llm'|'rule', suggestedFormat }]
  },
  { collection: "reports_titles" }
);
const TitlesReport = model("TitlesReport", TitlesSchema);

// ===== Env =====
const ENABLE_LLM =
  String(process.env.ENABLE_LLM_TITLES || "false").toLowerCase() === "true";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const TITLE_LIMIT = Number(process.env.TITLE_SUGGEST_LIMIT || 5);
const TZ = process.env.REPORT_TZ || "Asia/Seoul";

// ===== Helpers =====
function fmtDateKST(d = new Date()) {
  const parts = new Intl.DateTimeFormat("ko-KR", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(d)
    .reduce((o, p) => ((o[p.type] = p.value), o), {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// --- Rule-based fallback generator (no API needed) ---
function toNumberedHook(text) {
  // 키워드 안의 숫자 추출 → 없으면 5/7/3 랜덤 사용
  const m = text.match(/\d+/g);
  if (m && m.length) return m[0];
  const pool = [3, 5, 7, 10];
  return pool[Math.floor(Math.random() * pool.length)];
}

function shortenCore(text, max = 14) {
  // 너무 길면 핵심어만 (조잡하지만 안전)
  if (!text) return "";
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  // 핵심 키워드 후보: 공백 분해 후 상위 2~3단어
  const parts = t.split(" ");
  return parts.slice(0, 3).join(" ");
}

function buildRuleTitles(item, n = 5) {
  const core = shortenCore(item.text, 14);
  const num = toNumberedHook(item.text);
  const format = item.suggestedFormat || "자막형 요약";
  const variants = [
    `${core}, ${num}가지 핵심만`,
    `${core} 체크리스트 ${num}`,
    `${core} 실수하지 않게: ${num}포인트`,
    `${core} 이렇게 하세요 ${num}단계`,
    `${core} 모르면 손해! ${num}분 요약`,
  ];
  // 포맷 힌트 섞기
  return variants.slice(0, n).map((t) => `${t} (${format})`);
}

// --- Optional LLM (OpenAI) ---
async function buildLLMTitles(item, n = 5) {
  if (!ENABLE_LLM || !OPENAI_API_KEY) return null;

  // 동적 import (패키지 없을 때 에러 방지)
  let OpenAI;
  try {
    ({ default: OpenAI } = await import("openai"));
  } catch {
    return null;
  }
  const client = new OpenAI({ apiKey: OPENAI_API_KEY });

  const prompt = [
    `아래 키워드로 시니어 타깃 유튜브 영상 제목 ${n}개를 제안해줘.`,
    `- 키워드: "${item.text}"`,
    `- 톤: 신뢰, 간결, 숫자/체크리스트 활용`,
    `- 포맷: ${item.suggestedFormat || "자막형 요약"}`,
    `- 금지: 과장/낚시, 사람 이름`,
    `- 길이: 18자 내외`,
    `- 출력: 한 줄에 하나씩`,
  ].join("\n");

  try {
    // gpt-4o-mini 등 경량 모델 권장 (요금/속도)
    const res = await client.chat.completions.create({
      model: process.env.OPENAI_TITLE_MODEL || "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.7,
    });
    const text = res.choices?.[0]?.message?.content || "";
    const lines = text
      .split("\n")
      .map((s) => s.replace(/^\d+[\).\s-]?\s*/, "").trim())
      .filter(Boolean);
    return lines.slice(0, n);
  } catch (e) {
    console.warn("LLM title gen failed:", e.message);
    return null;
  }
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  // 최신 오퍼튜니티 리포트 1건
  const opp = await OpportunityReport.find({}, { date: 1, items: 1 })
    .sort({ generatedAt: -1 })
    .limit(1)
    .lean();
  if (!opp?.length || !opp[0]?.items?.length) {
    console.log("No opportunity report found.");
    await mongoose.disconnect();
    return;
  }

  const date = opp[0].date || fmtDateKST(new Date());
  const items = opp[0].items;

  const out = [];
  for (const item of items) {
    // LLM 시도 → 실패 시 룰 기반
    let titles = await buildLLMTitles(item, TITLE_LIMIT);
    let from = "llm";
    if (!titles || !titles.length) {
      titles = buildRuleTitles(item, TITLE_LIMIT);
      from = "rule";
    }
    out.push({
      fingerprint: item.fingerprint,
      text: item.text,
      suggestedFormat: item.suggestedFormat,
      titles,
      from,
    });
  }

  // 저장 (업서트) — 충돌 회피
  await TitlesReport.updateOne(
    { date },
    {
      $setOnInsert: { date },
      $set: { items: out },
      $currentDate: { generatedAt: true },
    },
    { upsert: true }
  );

  console.log(`✅ generate_titles done. date=${date} items=${out.length}`);
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ generate_titles failed:", e);
  process.exit(1);
});

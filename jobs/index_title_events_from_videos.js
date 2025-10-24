// jobs/index_title_events_from_videos.js
import "dotenv/config.js";
import crypto from "node:crypto";
import { connectMongo } from "../models/index.js";
import Video from "../models/Video.js";
import KeywordEvent from "../models/KeywordEvent.js";

/** ===== 토큰 규칙 (제목 전처리) ===== */
const STOPWORDS = new Set([
  // 일반/후킹
  "영상",
  "오늘",
  "정보",
  "필수",
  "무료",
  "완전",
  "진짜",
  "정말",
  "최고",
  "드디어",
  "바로",
  "지금",
  "다시",
  "이번",
  "전체",
  "리뷰",
  "추천",
  "공개",
  "확인",
  "방법",
  "모음",
  "속보",
  "뉴스",
  "경악",
  "충격",
  "완벽",
  "특급",
  "대박",
  "소름",
  "핵심",
  "총정리",
  "보세요",
  "주의",
  "꿀팁",
  "절대",
  "이유",
  "이후",
  "전",
  "후",
  "부터",
  "까지",
  "만",
  "으로",
  "하고",
  "하면",
  "에게",
  "에서",
  "같이",
  "이렇게",
  "이방법으로",
  "이음식",
  "사람도",
  "하나의",
  "준비한",
  "있습니다",
  "가능합니다",
  "신청하세요",
  "신청만",
  "나옵니다",
  "줍니다",
  "먹지마세요",
  "넣지마세요",
  "드세요",
  "무쳐보세요",
  // 채널/브랜딩 반복어
  "시니어",
  "노인",
  "시니어정보",
  "시니어복지",
  "시니어혜택",
  "건강한중년",
  "노년건강",
]);

const NUMERIC_RE =
  /^\d+(?:[.,]\d+)?(?:세|살|월|일|년|만원|억|천|%|개|가지|분|시간)?$/;
const IMPERATIVE_RE =
  /(하세|하세요|해요|합니다|됩니다|해봅|보세요|지마세요|하지마|했다|했습니다|되요|돼요)$/;

const HEALTH_ANCHORS = new Set([
  "치매",
  "혈압",
  "고혈압",
  "저혈압",
  "당뇨",
  "콜레스테롤",
  "중성지방",
  "간수치",
  "관절",
  "골다공증",
  "낙상",
  "통풍",
  "비만",
  "염분",
  "나트륨",
  "염증",
  "혈당",
]);
const FOOD_ANCHORS = new Set([
  "김치",
  "소금",
  "사과",
  "무국",
  "소고기",
  "가지나물",
  "두부",
  "현미",
  "견과",
  "등푸른생선",
  "우유",
  "요거트",
  "바나나",
]);
const LIFE_ANCHORS = new Set([
  "운동",
  "스트레칭",
  "걷기",
  "수면",
  "식단",
  "금연",
  "금주",
]);
const STORY_ANCHORS = new Set([
  "사연",
  "실화",
  "막장",
  "썰",
  "사이다",
  "불륜",
  "외도",
  "황혼",
  "이혼",
  "가정불화",
  "고부",
  "시월드",
  "유산",
  "상속",
  "층간소음",
  "갈등",
]);

function hasAnchor(t) {
  return (
    HEALTH_ANCHORS.has(t) ||
    FOOD_ANCHORS.has(t) ||
    LIFE_ANCHORS.has(t) ||
    STORY_ANCHORS.has(t)
  );
}
function norm(s = "") {
  return String(s)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function isGoodToken(t) {
  if (!t) return false;
  if (t.length < 2 || t.length > 20) return false;
  if (STOPWORDS.has(t)) return false;
  if (NUMERIC_RE.test(t)) return false;
  if (IMPERATIVE_RE.test(t)) return false;
  return true;
}

/** 제목 → 키워드 배열(2-gram 우선, 1-gram은 앵커만) */
function extractKeywordsFromTitle(title = "") {
  const words = norm(title).split(" ").filter(Boolean);
  const seen = new Set();
  const out = [];

  // 2-gram (둘 중 하나는 앵커)
  for (let i = 0; i < words.length - 1; i++) {
    const a = words[i],
      b = words[i + 1];
    if (!isGoodToken(a) || !isGoodToken(b)) continue;
    if (!(hasAnchor(a) || hasAnchor(b))) continue;
    const pair = `${a} ${b}`;
    if (!seen.has(pair)) {
      seen.add(pair);
      out.push(pair);
    }
  }

  // 1-gram (앵커만, 상한 3개)
  let uniAdded = 0;
  for (const w of words) {
    if (!isGoodToken(w)) continue;
    if (!hasAnchor(w)) continue;
    if (!seen.has(w)) {
      seen.add(w);
      out.push(w);
      uniAdded++;
      if (uniAdded >= 3) break;
    }
  }

  return out.slice(0, 15);
}

function sha1(s) {
  return crypto.createHash("sha1").update(s).digest("hex");
}

/** ===== 메인 ===== */
async function main() {
  await connectMongo(process.env.MONGO_URI);

  // 최근 N일만 인덱싱(기본 30일)
  const WINDOW_DAYS = Number(process.env.INDEX_TITLE_WINDOW_DAYS || 30);
  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

  // 선택적 필터: 특정 시드 텍스트가 있으면 제목에 포함된 것만
  const filterText = process.env.FILTER_SEED_TEXT;
  const q = { title: { $exists: true, $ne: "" }, publishedAt: { $gte: since } };
  if (filterText && filterText.trim()) {
    q.title.$regex = filterText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    q.title.$options = "i";
  }

  // 너무 많은 문서를 다 읽지 않도록 상한
  const LIMIT = Number(process.env.INDEX_TITLE_MAX_VIDEOS || 2000);

  const cursor = Video.find(q, {
    videoId: 1,
    title: 1,
    channelId: 1,
    publishedAt: 1,
  })
    .sort({ publishedAt: -1 })
    .limit(LIMIT)
    .lean()
    .cursor();

  let scanned = 0,
    inserted = 0,
    skipped = 0;

  for await (const v of cursor) {
    scanned++;
    const toks = extractKeywordsFromTitle(v.title || "");
    if (!toks.length) {
      skipped++;
      continue;
    }

    for (const text of toks) {
      const eventHash = sha1(`title|${v.videoId}|${text}`);
      // upsert: eventHash 유니크 기반으로 중복 방지
      await KeywordEvent.updateOne(
        { eventHash },
        {
          $setOnInsert: {
            eventHash,
            text,
            source: "title",
            ref: { videoId: v.videoId, channelId: v.channelId },
            lang: "ko",
            region: "KR",
            seenAt: v.publishedAt || new Date(),
            createdAt: new Date(),
          },
          $set: { updatedAt: new Date() },
        },
        { upsert: true }
      );
      inserted++;
    }
  }

  console.log(
    `✅ index_title_events_from_videos done. videos_scanned=${scanned}, events_upserted=${inserted}, videos_skipped=${skipped}`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("❌ index_title_events_from_videos failed:", err);
  process.exit(1);
});

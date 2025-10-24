// jobs/fetch_channel_uploads_rss.js
// ------------------------------------------------------------
// - 채널 RSS 수집(쿼터 0)
// - videos upsert(+needsStats:true)
// - 제목→키워드 이벤트 upsert(source:'title', eventHash 유니크)
// - 노이즈 컷: 불용어 확장, 숫자/어미 컷, 2-gram(앵커 포함) + 앵커 유니그램 소량
// ------------------------------------------------------------

import "dotenv/config";
import mongoose from "mongoose";
import fetch from "node-fetch";
import { XMLParser } from "fast-xml-parser";
import crypto from "node:crypto";

import Channel from "../models/Channel.js";
import Video from "../models/Video.js";
import KeywordEvent from "../models/KeywordEvent.js";

const REFRESH_MIN = Number(process.env.RSS_CHANNEL_REFRESH_MINUTES || 60);

// fast-xml-parser 설정
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
});

// ------------------------------------------------------------
// RSS 가져오기
async function fetchFeed(channelId) {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const res = await fetch(url, { headers: { Accept: "application/atom+xml" } });
  if (!res.ok) throw new Error(`RSS ${res.status}`);
  const xml = await res.text();
  return parser.parse(xml);
}

// RSS entry → 최소 영상 도큐먼트
function toDoc(entry) {
  const videoId = entry["yt:videoId"];
  const channelId = entry["yt:channelId"];
  const title = entry.title || "";
  const publishedAt = entry.published ? new Date(entry.published) : null;
  return { videoId, channelId, title, publishedAt };
}

// videos upsert (createdAt은 $setOnInsert, 나머지 $set)
async function upsertVideoMinimal(doc) {
  await Video.updateOne(
    { videoId: doc.videoId },
    {
      $setOnInsert: { createdAt: new Date() },
      $set: {
        channelId: doc.channelId,
        title: doc.title,
        publishedAt: doc.publishedAt,
        lastSeen: new Date(),
        updatedAt: new Date(),
        needsStats: true,
      },
    },
    { upsert: true }
  );
}

// ------------------------------------------------------------
// 노이즈 컷 & 토큰화

// ① 불용어(브랜딩/후킹/일반어)

const STOPWORDS = new Set([
  // 일반/후킹/군더더기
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
  "주의보",
  "반드시",
  "꼭",
  "필독",
  "바랍니다",
  "드립니다",
  "드렸습니다",
  "합니다",
  "됩니다",
  "했어요",
  "됐다",
  "된다",
  "최신",
  "핫",
  "베스트",
  "인기",
  "화제",
  "대형",
  "긴급",
  "긴급속보",
  "자세히",
  "완전정복",
  "완벽정리",
  "요약",
  "해결",
  // 채널/브랜딩 반복어
  "시니어",
  "노인",
  "시니어정보",
  "시니어복지",
  "시니어혜택",
  "건강한중년",
  "노년건강",
  "건강채널",
  "정보채널",
  // 음식 일반어(의미 약한 단독어)
  "맛있어집니다",
  "맛있게",
  "살림",
  "레시피",
  "요리",
  "간단",
  "초간단",
  "꿀조합",
]);
const NUMERIC_RE =
  /^\d+(?:[.,]\d+)?(?:세|살|월|일|년|만원|억|천|원|%|개|가지|분|시간|g|kg|kcal|회|단계|표|장)?$/;
const IMPERATIVE_RE =
  /(하세|하세요|하실|해요|합니다|됩니다|되세요|되십니다|되셨|해봅|보세요|보십시오|지마세요|하지마|했다|했습니다|되요|돼요|해두세|해두세요)$/;

// ④ 도메인 앵커(둘 중 최소 1개 포함 조건에 사용)
const HEALTH_ANCHORS = new Set([
  "치매",
  "알츠하이머",
  "파킨슨",
  "우울증",
  "불면증",
  "인지저하",
  "혈압",
  "고혈압",
  "저혈압",
  "맥박",
  "부정맥",
  "심부전",
  "협심증",
  "관상동맥",
  "당뇨",
  "혈당",
  "당화혈색소",
  "콜레스테롤",
  "중성지방",
  "지방간",
  "간수치",
  "간",
  "신장",
  "요산",
  "통풍",
  "골다공증",
  "골관절염",
  "퇴행성",
  "관절",
  "허리",
  "무릎",
  "어깨",
  "디스크",
  "척추관협착",
  "낙상",
  "균형",
  "현기증",
  "어지럼증",
  "빈혈",
  "부종",
  "탈수",
  "열탈진",
  "냉증",
  "면역",
  "염증",
  "염증성",
  "갑상선",
  "위염",
  "역류성",
  "소화불량",
  "변비",
  "치질",
  "치주",
  "충치",
]);

const FOOD_ANCHORS = new Set([
  "저염",
  "저당",
  "식이",
  "식단",
  "단백질",
  "칼슘",
  "비타민",
  "오메가3",
  "식이섬유",
  "수분",
  "염분",
  "나트륨",
  "당분",
  "트랜스지방",
  "포화지방",
  "김치",
  "소금",
  "간장",
  "고추장",
  "된장",
  "청국장",
  "두부",
  "콩",
  "검은콩",
  "사과",
  "바나나",
  "토마토",
  "양배추",
  "브로콜리",
  "시금치",
  "버섯",
  "견과",
  "현미",
  "등푸른생선",
  "고등어",
  "참치",
  "연어",
  "올리브유",
  "아마씨",
  "마늘",
  "양파",
  "생강",
  "강황",
  "요거트",
  "우유",
  "계란",
  "귀리",
  "퀴노아",
]);

const EXERCISE_ANCHORS = new Set([
  "운동",
  "홈트",
  "체조",
  "스트레칭",
  "유연성",
  "코어",
  "근력",
  "유산소",
  "걷기",
  "속보",
  "만보",
  "하체",
  "상체",
  "전신",
  "자세",
  "균형",
  "낙상예방",
  "호흡",
  "명상",
  "요가",
  "필라테스",
  "자전거",
  "수영",
  "수중운동",
  "재활",
  "물리치료",
  "마사지",
]);

const DIGITAL_ANCHORS = new Set([
  "스마트폰",
  "카카오톡",
  "문자",
  "전화",
  "이메일",
  "인터넷",
  "와이파이",
  "공동인증서",
  "공인인증서",
  "간편인증",
  "PASS",
  "정부24",
  "국세청",
  "홈택스",
  "토스",
  "카카오페이",
  "네이버인증",
  "보이스피싱",
  "스미싱",
  "피싱",
  "메신저피싱",
  "파밍",
  "사기",
  "사칭",
  "링크주의",
  "의심문자",
  "차단",
  "신고",
]);

const CARE_ANCHORS = new Set([
  "장기요양",
  "요양보험",
  "요양원",
  "주야간보호",
  "데이케어",
  "방문요양",
  "방문목욕",
  "등급판정",
  "1등급",
  "2등급",
  "3등급",
  "4등급",
  "5등급",
  "인지지원",
  "케어플랜",
  "수발",
  "돌봄",
  "보호자",
  "치매가족",
  "노인맞춤돌봄",
  "재가복지",
]);

const HOUSING_ANCHORS = new Set([
  "주택연금",
  "역모기지",
  "전세",
  "월세",
  "공공임대",
  "행복주택",
  "매입임대",
  "전월세보증금",
  "LH",
  "SH",
  "무장애주택",
  "리모델링",
  "안전바",
  "손잡이",
  "미끄럼방지",
  "단차제거",
]);
const MOBILITY_ANCHORS = new Set([
  "경로우대",
  "무임승차",
  "지하철무임",
  "버스할인",
  "택시바우처",
  "교통비",
  "교통카드",
  "이동지원",
  "복지차량",
  "휠체어",
  "보행보조기",
]);
const WELFARE_ANCHORS = new Set([
  "기초연금",
  "국민연금",
  "퇴직연금",
  "주택연금",
  "유족연금",
  "장애연금",
  "보조금",
  "지원금",
  "바우처",
  "돌봄바우처",
  "가사서비스",
  "문화누리",
  "에너지바우처",
  "노인일자리",
  "사회서비스형",
  "시장형",
  "취업형",
  "경로당",
  "복지관",
  "평생교육",
  "문화센터",
]);
const TAX_ANCHORS = new Set([
  "세금",
  "소득세",
  "종합소득세",
  "연금소득",
  "근로소득",
  "사업소득",
  "분리과세",
  "종합과세",
  "공제",
  "소득공제",
  "세액공제",
  "의료비공제",
  "기부금공제",
  "표준세액",
  "분납",
  "환급",
  "연말정산",
  "상속",
  "상속세",
  "증여",
  "증여세",
  "재산세",
  "취득세",
  "양도세",
  "등록면허세",
]);
const FINANCE_ANCHORS = new Set([
  "IRP",
  "연금저축",
  "퇴직연금DC",
  "DB",
  "ETF",
  "배당",
  "국채",
  "회사채",
  "MMF",
  "예적금",
  "금리",
  "환율",
  "물가",
  "생활물가",
]);
const SYSTEM_ANCHORS = new Set([
  "보건복지부",
  "국민연금공단",
  "건강보험공단",
  "장기요양보험",
  "노인장기요양",
  "부양의무자",
  "기준중위소득",
  "수급자",
  "기초수급자",
  "차상위",
  "근로장려금",
  "자녀장려금",
  "긴급복지",
  "생계급여",
  "의료급여",
  "주거급여",
  "교육급여",
]);
const LEGAL_ANCHORS = new Set([
  "유언장",
  "상속분",
  "유류분",
  "사전연명의료의향서",
  "연명의료결정",
  "사전의료지시서",
  "성년후견",
  "한정후견",
  "대리인",
  "신탁",
  "공증",
  "인감",
  "위임장",
]);
const JOB_ANCHORS = new Set([
  "신중년",
  "재취업",
  "취업",
  "알바",
  "파트",
  "노인일자리",
  "소득공유",
  "특고",
  "프리랜서",
  "사회서비스형",
  "디지털배움터",
]);
const AID_ANCHORS = new Set([
  "보청기",
  "돋보기",
  "휠체어",
  "지팡이",
  "보행보조기",
  "치매인식표",
  "낙상매트",
  "혈압계",
  "혈당계",
  "약상자",
  "복약도우미",
]);

const LIFESTYLE_ANCHORS = new Set([
  "운동",
  "스트레칭",
  "걷기",
  "수면",
  "식단",
  "금연",
  "금주",
  "재활",
  "물리치료",
  "호흡",
  "명상",
  "요가",
  "자세",
  "균형",
  "낙상예방",
  "실내운동",
  "유산소",
  "근력",
  "유연성",
  "체중",
  "혈당관리",
  "식이",
  "저염",
  "저당",
]);

const ALL_ANCHOR_SETS = [
  HEALTH_ANCHORS,
  FOOD_ANCHORS,
  EXERCISE_ANCHORS,
  DIGITAL_ANCHORS,
  CARE_ANCHORS,
  HOUSING_ANCHORS,
  MOBILITY_ANCHORS,
  WELFARE_ANCHORS,
  TAX_ANCHORS,
  FINANCE_ANCHORS,
  SYSTEM_ANCHORS,
  LEGAL_ANCHORS,
  JOB_ANCHORS,
  AID_ANCHORS,
  LIFESTYLE_ANCHORS,
];
function hasAnchor(t) {
  for (const S of ALL_ANCHOR_SETS) if (S.has(t)) return true;
  return false;
}

// 정규화/토큰 검증(그대로)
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

// 2-gram 우선(둘 중 1개 앵커 필수) + 앵커 유니그램 소량
function extractKeywordsFromTitle(title = "") {
  const words = norm(title).split(" ").filter(Boolean);
  const seen = new Set();
  const bi = [];
  for (let i = 0; i < words.length - 1; i++) {
    const a = words[i],
      b = words[i + 1];
    if (!isGoodToken(a) || !isGoodToken(b)) continue;
    if (!(hasAnchor(a) || hasAnchor(b))) continue;
    const pair = `${a} ${b}`;
    if (!seen.has(pair)) {
      seen.add(pair);
      bi.push(pair);
    }
  }
  const uni = [];
  for (const w of words) {
    if (!isGoodToken(w)) continue;
    if (!hasAnchor(w)) continue; // 앵커만 허용
    if (!seen.has(w)) {
      seen.add(w);
      uni.push(w);
    }
    if (uni.length >= 2) break; // 유니그램 더 보수적으로
  }
  const MAX_RETURN = 15;
  return [...bi, ...uni].slice(0, MAX_RETURN);
}

// ------------------------------------------------------------
// 이벤트 해시 & 이벤트 upsert

function makeEventHash({ text, videoId, source }) {
  const key = `${source}|${videoId}|${norm(text)}`;
  return crypto.createHash("md5").update(key, "utf8").digest("hex");
}

// keyword_events(title) upsert (키: eventHash, 스키마: ref.videoId)
async function upsertTitleEvents(videoId, title) {
  if (!videoId || !title) return 0;
  const tokens = extractKeywordsFromTitle(title);
  let touched = 0;

  for (const t of tokens) {
    const eventHash = makeEventHash({ text: t, videoId, source: "title" });

    const res = await KeywordEvent.updateOne(
      { eventHash }, // 유니크 인덱스와 동일 키
      {
        $setOnInsert: {
          eventHash,
          text: t,
          source: "title",
          ref: { videoId }, // ✅ 스키마 준수 (루트 videoId 금지)
          weight: 1.0,
          createdAt: new Date(),
        },
        $set: { seenAt: new Date() },
        $currentDate: { updatedAt: true },
      },
      { upsert: true }
    );

    if (res.upsertedCount || res.modifiedCount) touched++;
  }
  return touched;
}

// ------------------------------------------------------------
// 메인

async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const totalChannels = await Channel.countDocuments();
  if (!totalChannels) {
    console.log(
      "ℹ️ channels가 비어있습니다. 먼저 seed/resolve 단계를 실행하세요."
    );
    await mongoose.disconnect();
    return;
  }

  // 오래된 채널 우선 선택 (쿨다운)
  const cutoff = new Date(Date.now() - REFRESH_MIN * 60 * 1000);
  let channels = await Channel.find({ updatedAt: { $lt: cutoff } })
    .sort({ updatedAt: 1 })
    .limit(200)
    .lean();

  // 초기 가동/풀 스캔용 fallback
  if (!channels.length) {
    channels = await Channel.find({}).sort({ updatedAt: 1 }).limit(50).lean();
  }

  let videoCount = 0;
  let eventCount = 0;

  for (const ch of channels) {
    if (!ch.channelId) continue;
    try {
      const feed = await fetchFeed(ch.channelId);
      const entries = Array.isArray(feed.feed?.entry)
        ? feed.feed.entry
        : feed.feed?.entry
        ? [feed.feed.entry]
        : [];

      for (const e of entries) {
        const v = toDoc(e);
        if (v.videoId && v.channelId) {
          await upsertVideoMinimal(v);
          eventCount += await upsertTitleEvents(v.videoId, v.title);
          videoCount++;
        }
      }

      // 채널 타임스탬프 갱신
      await Channel.updateOne(
        { _id: ch._id },
        { $set: { lastSeen: new Date(), updatedAt: new Date() } }
      );

      // 연속 호출 완화
      await new Promise((r) => setTimeout(r, 120));

      console.log(`📰 RSS ${ch.channelId}: entries=${entries.length}`);
    } catch (err) {
      console.error(`RSS fail ${ch.channelId}:`, err.message);
    }
  }

  console.log(
    `✅ fetch_channel_uploads_rss done. videos=${videoCount}, title_events=${eventCount}, channels=${channels.length}`
  );
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

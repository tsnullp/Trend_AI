// /lib/normalize.js
// 외부 패키지 없음

const KOREAN_STOPWORDS = [
  "영상",
  "추천",
  "최신",
  "무료",
  "구독",
  "좋아요",
  "시청",
  "조회수",
  "뉴스",
  "건강뉴스",
  "건강정보",
  "newshorts",
  "shorts",
  "사회문화",
  "생활문화",
  "a",
  "to",
  "z",
  "안내",
  "공지",
  "주의",
  "필독",
  "모음",
  "총정리",
];

// (추가) 자주 보이는 군더더기 문구 컷(문장 중간에서도 등장)
const FILLER_PATTERNS = [
  /a\s*to\s*z/gi,
  /총정리|완전정복|비밀|꿀팁|필독|모음/gi,
];

// 도메인에 맞춘 간단 합성어 분해 규칙 (필요 시 계속 추가)
const COMPOUND_RULES = [
  [/초기증상/g, "초기 증상"],
  [/고혈압초기/g, "고혈압 초기"],
  [/혈압약/g, "혈압 약"],
  [/치매예방/g, "치매 예방"],
  [/관절통/g, "관절 통"],
  [/부작용/g, "부 작용"],
  [/복용법/g, "복용 법"],
  [/생활습관/g, "생활 습관"],
  [/식단관리/g, "식단 관리"],
  [/운동법/g, "운동 법"],
];

export function normalizeText(raw) {
  if (!raw || typeof raw !== "string") return "";
  let text = raw.normalize("NFC");
  text = text.replace(/[\u0000-\u001F\u007F]/g, " ");

  // (추가) 필러 제거
  for (const rx of FILLER_PATTERNS) text = text.replace(rx, " ");

  // 합성어 분해(COMPOUND_RULES ... 기존 유지)

  text = text.replace(/[^\p{L}\p{N}\s]/gu, " ");
  text = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (text.length < 2 || text.length > 100) return "";

  const tokens = text.split(" ").filter(Boolean);
  const allStop =
    tokens.length > 0 && tokens.every((t) => KOREAN_STOPWORDS.includes(t));
  if (allStop) return "";

  return tokens.join(" ");
}

export default normalizeText;

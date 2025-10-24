// /lib/noise.js
// 목적: 수집 텍스트의 노이즈 여부 판정 + 간단 정리
// 사용처: 모든 이벤트 저장 직전 (suggest/chips/title/desc/hashtag/comment)
// 외부 패키지: 없음

import { normalizeText } from "./normalize.js";

const MAX_LEN = Number(process.env.NOISE_MAX_LEN || 80); // 너무 긴 문장 컷
const MIN_LEN = Number(process.env.NOISE_MIN_LEN || 2); // 너무 짧으면 컷
const MAX_TOKENS = Number(process.env.NOISE_MAX_TOKENS || 12); // 토큰 상한(과적합 방지)
const MAX_HASHTAGS = Number(process.env.NOISE_MAX_HASHTAGS || 5);

// 프로모션/콜투액션/연락처 유도 문구
const PROMO_PATTERNS = [
  /구독|좋아요|알림\s*설정|이벤트|당첨|광고|협찬|스폰/gi,
  /구매|쇼핑몰|링크|쿠팡|최저가|특가|할인/gi,
  /문의|상담|예약|전화|연락|카톡|카카오톡|오픈채팅/gi,
];

// URL/멘션/연속문자/숫자도배
const URL_RE = /https?:\/\/[^\s]+|www\.[^\s]+/i;
const MENTION_RE = /@[A-Za-z가-힣0-9_]+/g;
const REPEAT_CHAR_RE = /(.)\1{3,}/; // 같은 문자 4회 이상 반복
const REPEAT_DIGIT_RE = /(\d)\1{3,}/; // 같은 숫자 4회 이상 반복
const ONLY_DIGITS_RE = /^\d{3,}$/; // 숫자 3+만
const ONLY_SYMBOLS_RE = /^[^\p{L}\p{N}]+$/u; // 문자/숫자 아예 없음

// 대문자 영어 도배(스팸 헤드라인 패턴)
const ALL_CAPS_LONG_RE = /^[A-Z\s]{10,}$/;

// 해시태그 개수 세기
function countHashtags(raw) {
  const m = raw.match(/#[^\s#]+/g);
  return m ? m.length : 0;
}

function langNoiseRatio(raw) {
  // 한글/영문/숫자 비율로 간단 판정 (너무 기호만 많으면 컷)
  const letters = (raw.match(/[\p{L}\p{N}]/gu) || []).length;
  const nonLetters = (raw.match(/[^\p{L}\p{N}\s]/gu) || []).length;
  const total = letters + nonLetters + 1;
  return nonLetters / total; // 0~1, 높을수록 노이즈
}

export function sanitizeForEvent(rawText, source = "") {
  if (!rawText) return { ok: false, reason: "empty" };
  const raw = String(rawText).trim();

  // 0) 기초 컷
  if (raw.length < MIN_LEN) return { ok: false, reason: "too_short" };
  if (raw.length > MAX_LEN) return { ok: false, reason: "too_long" };
  if (URL_RE.test(raw)) return { ok: false, reason: "url" };
  if (REPEAT_CHAR_RE.test(raw) || REPEAT_DIGIT_RE.test(raw))
    return { ok: false, reason: "repeat" };
  if (ONLY_DIGITS_RE.test(raw) || ONLY_SYMBOLS_RE.test(raw))
    return { ok: false, reason: "nonnlp" };
  if (ALL_CAPS_LONG_RE.test(raw)) return { ok: false, reason: "all_caps" };
  if (langNoiseRatio(raw) > 0.55) return { ok: false, reason: "symbol_heavy" };

  // 1) 소스별 규칙
  if (source === "desc" || source === "hashtag") {
    for (const rx of PROMO_PATTERNS)
      if (rx.test(raw)) return { ok: false, reason: "promo" };
  }
  if (source === "hashtag" && countHashtags(raw) > MAX_HASHTAGS) {
    return { ok: false, reason: "too_many_hashtags" };
  }

  // 2) 멘션 제거 등 라이트 클린
  let cleaned = raw.replace(MENTION_RE, "").replace(/\s+/g, " ").trim();

  // 3) 정규화 + 토큰 캡
  const norm = normalizeText(cleaned);
  if (!norm) return { ok: false, reason: "normalized_empty" };

  const tokens = norm.split(" ").filter(Boolean);
  if (tokens.length > MAX_TOKENS) {
    // 앞쪽 정보만 유지(대부분 앞부분이 의미핵심)
    cleaned = tokens.slice(0, MAX_TOKENS).join(" ");
  } else {
    cleaned = tokens.join(" ");
  }

  // 최종 길이 재검
  if (cleaned.length < MIN_LEN) return { ok: false, reason: "too_short_after" };

  return { ok: true, text: cleaned };
}

// lib/seed_rules.js (ESM)
export const MAX_TOKENS = 6; // 허용 최대 단어 개수(공백 5개)
export const MIN_LEN = 2;
export const MAX_LEN = 20;

export function normalizeSeedText(t = "") {
  return String(t)
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[|]+/g, " ")
    .replace(/[“”"']/g, "")
    .replace(/[(){}\[\]]/g, "")
    .replace(/\s{2,}/g, " ")
    .toLowerCase();
}

export function isHandle(t = "") {
  return /^@[a-z0-9._-]{2,}$/i.test(String(t).trim());
}
export function hasUrlOrAd(t = "") {
  return /(https?:\/\/|www\.|구독|이벤트|특가|할인)/i.test(t);
}
export function tokenCount(t = "") {
  return t.trim() ? t.trim().split(/\s+/).length : 0;
}
export function isSentenceLike(t = "") {
  return tokenCount(t) > MAX_TOKENS || /[:|]/.test(t);
}

// 유효하면 {ok:true, kind:'handle'|'keyword', text:정규화텍스트}
// 불가하면 {ok:false, reason:'…'}
export function validateSeed(raw = "") {
  const original = String(raw || "").trim();
  if (!original) return { ok: false, reason: "empty" };

  if (isHandle(original)) {
    return { ok: true, kind: "handle", text: original }; // 핸들은 소문자화하지 않음(대소문자 유지)
  }

  const n = normalizeSeedText(original);
  if (hasUrlOrAd(n)) return { ok: false, reason: "url_or_ad" };
  const len = n.replace(/\s/g, "").length;
  if (len < MIN_LEN) return { ok: false, reason: "too_short" };
  if (len > MAX_LEN) return { ok: false, reason: "too_long" };
  if (isSentenceLike(n)) return { ok: false, reason: "sentence_like" };

  return { ok: true, kind: "keyword", text: n };
}

// /lib/fingerprint.js
import crypto from "crypto";
import { normalizeText } from "./normalize.js";

// 한글/영문/숫자 시퀀스를 토큰으로 추출
function splitTokens(normalized) {
  // \p{L} = Letter(한글 포함), \p{N} = Number
  // 시퀀스 단위로 긁어오기
  const matches = normalized.match(/[\p{L}\p{N}]+/gu) || [];
  return matches
    .map((t) => t.trim())
    .filter((t) => t && t.length > 1 && !/^\d+$/.test(t)); // 1글자/숫자-only 제거
}

export function generateFingerprint(raw) {
  const normalized = normalizeText(raw);
  if (!normalized) return null;

  const tokens = splitTokens(normalized);

  // 사전식 정렬 → 의미 동일하면 순서 상관없이 동일 키
  const sorted = tokens.sort((a, b) => a.localeCompare(b));
  const joined = sorted.join("_");

  const hash = crypto.createHash("md5").update(joined).digest("hex");
  return hash;
}

export default generateFingerprint;

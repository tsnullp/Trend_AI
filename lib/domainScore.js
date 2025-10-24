// /lib/domainScore.js
import { readFile } from "fs/promises";

// 캐시
let DICT = null;
export async function loadDomainsDict() {
  if (DICT) return DICT;
  const data = await readFile(
    new URL("../config/domains.json", import.meta.url),
    "utf8"
  );
  DICT = JSON.parse(data);
  return DICT;
}

function countMatches(tokens, text, list = []) {
  if (!list?.length) return 0;
  let score = 0;
  const set = new Set(tokens);
  for (const kw of list) {
    if (!kw) continue;
    if (set.has(kw)) {
      score += 1;
      continue;
    } // 완전일치 +1
    if (text.includes(kw)) score += 0.2; // 부분일치 +0.2 (낮춤)
    if (score >= 1.0) break; // ★ 도메인별 상한
  }
  return Math.min(score, 1.0);
}

export function calcRuleScores(normalizedText, dict, opts = {}) {
  const tokensAll = (normalizedText || "").split(" ").filter(Boolean);
  const tokens = (normalizedText || "").split(" ").filter(Boolean);
  const text = normalizedText || "";

  const scores = {};
  for (const [code, cfg] of Object.entries(dict)) {
    const { keywords = [], negative = [], boost = 1.0 } = cfg || {};
    let s = countMatches(tokens, text, keywords);
    s -= countMatches(tokens, text, negative);
    s = Math.max(0, s) * (boost || 1.0);
    scores[code] = Math.min(s, 1.0); // 보수적 캡
  }

  // 힌트/바이어스
  const seniorHints = ["시니어", "노인", "은퇴", "노년", "중장년", "실버"];
  const hasSeniorHint = seniorHints.some((h) => text.includes(h));
  const seniorBias = hasSeniorHint ? 0.1 : 0; // 약화

  const seedBias =
    Array.isArray(opts.seedDomains) && opts.seedDomains.length ? 0.2 : 0; // 약화
  if (seedBias > 0) {
    for (const d of opts.seedDomains) {
      if (scores[d] !== undefined)
        scores[d] = Math.min(1.0, scores[d] + seedBias);
    }
  }

  // 임계치 상향 (태깅 쉽게 안 함)
  const TAG_THRESHOLD = 0.5;
  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const domainTags = sorted
    .filter(([_, v]) => v >= TAG_THRESHOLD)
    .slice(0, 2)
    .map(([k]) => k);

  // seniorScore: 상한이 잘 안 터지도록 S-커브 느낌
  const top = sorted.length ? sorted[0][1] : 0; // 0~1
  const seniorScore = Math.min(0.95, top * 0.6 + seniorBias); // 최대 0.95

  return { ruleScoreMap: scores, domainTags, seniorScore };
}

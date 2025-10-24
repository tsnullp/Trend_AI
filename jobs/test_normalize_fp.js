import { normalizeText } from "../lib/normalize.js";
import { generateFingerprint } from "../lib/fingerprint.js";

const samples = [
  "  고혈압 초기증상!! ",
  "고혈압  초기  증상",
  "초기 증상 고혈압",
  "고혈압초기 증상!!",
];

for (const s of samples) {
  const n = normalizeText(s);
  const fp = generateFingerprint(s);
  console.log({ raw: s, normalized: n, fp });
}

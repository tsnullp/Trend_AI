// /lib/eventHash.js
import crypto from "crypto";
import { normalizeText } from "./normalize.js";

export function makeEventHash({ text, source, seedId, videoId = "" }) {
  const norm = normalizeText(text || "");
  const key = [source || "", String(seedId || ""), norm, videoId || ""].join(
    "|"
  );
  return crypto.createHash("md5").update(key).digest("hex");
}

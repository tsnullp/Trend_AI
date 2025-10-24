// /lib/youtubeComments.js
import { fetchWithTimeout } from "./fetchTimeout.js";
const BASE = "https://www.googleapis.com/youtube/v3";
function assertKey() {
  const k = process.env.YT_API_KEY;
  if (!k) throw new Error("YT_API_KEY is required");
  return k;
}

async function request(url) {
  // 15초 타임아웃
  const res = await fetchWithTimeout(url, {}, 15000);
  if (!res.ok) {
    let reason = `${res.status}`;
    try {
      const j = await res.json();
      reason = j?.error?.errors?.[0]?.reason || j?.error?.message || reason;
    } catch {}
    const e = new Error(`http ${res.status} ${reason}`);
    e.status = res.status;
    e.reason = reason;
    throw e;
  }
  return res.json();
}

export async function ytFetchComments(videoId, maxResults = 20) {
  const key = assertKey();
  const url = new URL(`${BASE}/commentThreads`);
  url.searchParams.set("key", key);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("videoId", videoId);
  url.searchParams.set("maxResults", String(Math.min(100, maxResults)));
  url.searchParams.set("order", "relevance");

  // 재시도(최대 2회)
  let attempt = 0;
  while (true) {
    try {
      const json = await request(url);
      const out = [];
      for (const it of json.items || []) {
        const s = it?.snippet?.topLevelComment?.snippet;
        if (!s) continue;
        const txt = (s.textDisplay || s.textOriginal || "").toString().trim();
        if (!txt) continue;
        out.push({
          text: txt.replace(/\n+/g, " "),
          author: s.authorDisplayName || "",
          publishedAt: s.publishedAt || null,
          likeCount: s.likeCount || 0,
        });
      }
      return out;
    } catch (err) {
      // 댓글 비활성/권한 문제: 바로 패스
      if (
        err.status === 403 &&
        /disabled|forbidden|commentsDisabled/i.test(err.reason || "")
      ) {
        console.warn(`[ytFetchComments] comments disabled for ${videoId}`);
        return [];
      }
      // 과속/쿼터: 429 또는 rateLimitExceeded → 백오프 후 재시도
      if (err.status === 429 || /rateLimit|quota/i.test(err.reason || "")) {
        attempt++;
        if (attempt > 2) {
          console.warn(
            `[ytFetchComments] rate limit exceed, giving up: ${videoId}`
          );
          return [];
        }
        const backoff = 1000 * Math.pow(2, attempt); // 2s,4s
        console.warn(
          `[ytFetchComments] backoff ${backoff}ms for ${videoId}: ${err.reason}`
        );
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      // 기타 403(지역/연령 제한 등): 로깅 후 패스
      if (err.status === 403) {
        console.warn(`[ytFetchComments] 403 for ${videoId}: ${err.reason}`);
        return [];
      }
      // 그 외는 1회만 로깅하고 패스
      console.warn(`[ytFetchComments] error ${videoId}: ${err.message}`);
      return [];
    }
  }
}

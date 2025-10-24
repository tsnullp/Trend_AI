// /lib/youtubeApi.js
const BASE = "https://www.googleapis.com/youtube/v3";

function assertKey() {
  const key = process.env.YT_API_KEY;
  if (!key) throw new Error("YT_API_KEY is required");
  return key;
}

// 검색: 키워드 → videoId[] (업로드 최신순 기본)
export async function ytSearchIds(q, maxResults = 10) {
  const key = assertKey();
  const url = new URL(`${BASE}/search`);
  url.searchParams.set("key", key);
  url.searchParams.set("part", "id");
  url.searchParams.set("type", "video");
  url.searchParams.set("maxResults", String(maxResults));
  url.searchParams.set("order", "date");
  url.searchParams.set("q", q);

  const res = await fetch(url);
  if (!res.ok) throw new Error(`ytSearchIds http ${res.status}`);
  const json = await res.json();
  const ids = (json.items || []).map((it) => it?.id?.videoId).filter(Boolean);
  return ids;
}

// 비디오 상세: 제목/설명/태그
export async function ytVideosMeta(ids) {
  if (!ids?.length) return [];
  const key = assertKey();

  const url = new URL(`${BASE}/videos`);
  url.searchParams.set("key", key);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("id", ids.join(","));

  const res = await fetch(url);
  if (!res.ok) throw new Error(`ytVideosMeta http ${res.status}`);
  const json = await res.json();

  return (json.items || []).map((v) => {
    const s = v?.snippet || {};
    return {
      videoId: v?.id,
      title: s.title || "",
      desc: s.description || "",
      tags: s.tags || [],
      channelId: s.channelId || "",
      publishedAt: s.publishedAt || null,
    };
  });
}

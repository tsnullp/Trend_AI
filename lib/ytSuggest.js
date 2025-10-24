// /lib/ytSuggest.js
// 외부 패키지 없이 Node v18 내장 fetch 사용

const BASE =
  "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=";

export async function ytSuggest(query) {
  const url = BASE + encodeURIComponent(query);
  const res = await fetch(url, {
    method: "GET",
    headers: {
      // 안전용 기본 헤더
      accept: "application/json,text/plain,*/*",
      "accept-language": "ko-KR,ko;q=0.9",
      "user-agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    },
  });
  if (!res.ok) throw new Error(`ytSuggest http ${res.status}`);
  const data = await res.json(); // ["query", ["a","b","c"]]
  const list = Array.isArray(data?.[1]) ? data[1] : [];
  // 간단 클린(양쪽 공백 제거 + 빈 값 제거)
  return list.map((s) => (s || "").toString().trim()).filter(Boolean);
}

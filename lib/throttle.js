// /lib/throttle.js
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function throttleRpm(fn, rpm) {
  // rpm: 요청/분 (예: 30)
  const interval = Math.max(2000, Math.floor(60000 / Math.max(1, rpm))); // 최소 2초 간격(안전)
  let last = 0;
  return async (...args) => {
    const now = Date.now();
    const wait =
      Math.max(0, last + interval - now) + Math.floor(Math.random() * 250); // 랜덤 지터
    if (wait > 0) await sleep(wait);
    last = Date.now();
    return fn(...args);
  };
}

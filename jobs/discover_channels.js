// jobs/discover_channels.js
// - keywords 상위 K개를 seed로 삼아 search.list(type=channel) 호출
// - channels.list로 구독자수/국가 등 확보
// - 구독자/지역/최근 업로드(선택) 필터 후 seeds에 status:"pending"으로 등록
// - 쿼터 예산/최대 신규 채널수 제한

import "dotenv/config";
import fetch from "node-fetch";
import mongoose from "mongoose";

import Keyword from "../models/Keyword.js";
import Seed from "../models/Seed.js";
import Channel from "../models/Channel.js";

// ====== ENV ======
const API_KEY = process.env.YT_API_KEY;
if (!API_KEY) {
  console.error("❌ YOUTUBE_API_KEY 가 필요합니다 (.env 확인)");
  process.exit(1);
}

const TOP_K = Number(process.env.DISCOVER_TOP_K || 30); // 상위 키워드 개수
const WINDOW_DAYS = Number(process.env.DISCOVER_WINDOW_DAYS || 7); // 최근 창 (키워드 lastSeen)
const MIN_SCORE = Number(process.env.DISCOVER_MIN_SCORE || 0.55); // 최소 seniorScore
const MIN_SRC = Number(process.env.DISCOVER_MIN_SOURCECOUNT || 2); // 최소 발생수

const MAX_SEARCH_KEYWORDS = Number(process.env.DISCOVER_MAX_SEARCHES || 10); // 이번 라운드 검색할 키워드 수
const RESULTS_PER_KEYWORD = Number(
  process.env.DISCOVER_RESULTS_PER_KEYWORD || 5
);

const MIN_SUBS = Number(process.env.DISCOVER_MIN_SUBS || 1000);
const MAX_SUBS = Number(process.env.DISCOVER_MAX_SUBS || 500000);

const REGION = process.env.DISCOVER_REGION || "KR";
const LANG = process.env.DISCOVER_LANG || "ko";

const MAX_NEW_CHANNELS = Number(process.env.DISCOVER_MAX_NEW || 20); // 이번 라운드 신규 채널 cap

const CHECK_RECENT =
  String(process.env.DISCOVER_CHECK_RECENT || "false") === "true"; // 최근 업로드 확인 여부(쿼터↑)
const RECENT_DAYS = Number(process.env.DISCOVER_RECENT_DAYS || 90);

const BASE = "https://www.googleapis.com/youtube/v3";

// ====== 유틸 ======
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ytGet(url, params) {
  const qs = new URLSearchParams({ key: API_KEY, ...params });
  const res = await fetch(`${url}?${qs}`);
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`YT ${res.status} ${url} :: ${txt.slice(0, 200)}`);
  }
  return res.json();
}

// ====== 1) 키워드 상위 K 추출 ======
async function pickTopKeywords() {
  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const items = await Keyword.find(
    {
      lastSeen: { $gte: since },
      seniorScore: { $gte: MIN_SCORE },
      sourceCount: { $gte: MIN_SRC },
    },
    { text: 1, seniorScore: 1, sourceCount: 1 }
  )
    .sort({ seniorScore: -1, sourceCount: -1 })
    .limit(TOP_K)
    .lean();

  // 너무 긴 문구 방지: 2~20자, 공백 1~2개만 허용
  const filtered = items
    .map((k) => String(k.text || "").trim())
    .filter((t) => t.length >= 2 && t.length <= 40 && /\S/.test(t));

  // 상위에서 MAX_SEARCH_KEYWORDS 만큼만 사용
  return filtered.slice(0, MAX_SEARCH_KEYWORDS);
}

// ====== 2) search.list(type=channel) ======
async function searchChannelsByKeyword(q) {
  const data = await ytGet(`${BASE}/search`, {
    part: "snippet",
    q,
    type: "channel",
    maxResults: String(RESULTS_PER_KEYWORD),
    regionCode: REGION,
    relevanceLanguage: LANG,
    safeSearch: "none",
  });
  // channelId 뽑기
  const chIds = (data.items || [])
    .map((it) => it?.snippet?.channelId || it?.id?.channelId)
    .filter(Boolean);
  return [...new Set(chIds)];
}

// ====== 3) channels.list (통계/속성) ======
async function getChannelDetails(ids) {
  if (!ids.length) return [];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  const out = [];
  for (const chunk of chunks) {
    const data = await ytGet(`${BASE}/channels`, {
      part: "snippet,statistics",
      id: chunk.join(","),
      maxResults: "50",
    });
    for (const it of data.items || []) {
      const channelId = it.id;
      const title = it.snippet?.title || "";
      const customUrl = it.snippet?.customUrl || null; // 일부는 핸들/커스텀URL
      const country = it.snippet?.country || null;
      const subs = Number(it.statistics?.subscriberCount || 0);
      out.push({ channelId, title, customUrl, country, subscriberCount: subs });
    }
    // 살짝 텀
    await sleep(120);
  }
  return out;
}

// ====== 4) (선택) 최근 업로드 확인 (search.list type=video, order=date) ======
async function hasRecentUpload(channelId) {
  if (!CHECK_RECENT) return true; // 체크 비활성 시 항상 pass
  const data = await ytGet(`${BASE}/search`, {
    part: "snippet",
    channelId,
    type: "video",
    order: "date",
    maxResults: "1",
  });
  const item = (data.items || [])[0];
  if (!item) return false;
  const publishedAt = new Date(item.snippet?.publishedAt || 0);
  const since = new Date(Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000);
  return publishedAt >= since;
}

// ====== 5) DB upsert (seeds: pending, channels: 기본정보) ======
async function upsertDiscoveredChannel(ch) {
  // channels
  await Channel.updateOne(
    { channelId: ch.channelId },
    {
      $setOnInsert: {
        channelId: ch.channelId,
        createdAt: new Date(),
      },
      $set: {
        title: ch.title,
        customUrl: ch.customUrl,
        country: ch.country,
        subscriberCount: ch.subscriberCount,
        lastSeen: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true }
  );

  // seeds (type: channel, text는 UC로 저장 → 모호성 최소화)
  await Seed.updateOne(
    { fingerprint: ch.channelId, type: "channel" },
    {
      $setOnInsert: {
        text: ch.channelId, // UC… 형태
        fingerprint: ch.channelId,
        type: "channel",
        status: "pending", // 먼저 pending으로
        firstSeen: new Date(),
      },
      $set: { lastSeen: new Date() },
    },
    { upsert: true }
  );
}

// ====== MAIN ======
async function main() {
  await mongoose.connect(process.env.MONGO_URI);

  const kws = await pickTopKeywords();
  console.log(`[discover] keywords picked:`, kws);

  const collected = new Set();
  for (const q of kws) {
    try {
      const ids = await searchChannelsByKeyword(q);
      ids.forEach((id) => collected.add(id));
      // 쿼터 과소비 방지 텀
      await sleep(150);
      if (collected.size >= MAX_NEW_CHANNELS * 3) break; // 후보 과다 방지
    } catch (e) {
      if (String(e.message).includes("quota")) {
        console.error("❌ quotaExceeded (search) → 중단");
        break;
      }
      console.error(`search fail "${q}":`, e.message);
    }
  }

  const ids = [...collected];
  console.log(`[discover] candidate channels (raw): ${ids.length}`);

  // 상세
  let details = [];
  try {
    details = await getChannelDetails(ids);
  } catch (e) {
    console.error("channels.list fail:", e.message);
  }

  // 필터링
  const filtered = [];
  for (const ch of details) {
    if (ch.subscriberCount < MIN_SUBS || ch.subscriberCount > MAX_SUBS)
      continue;
    let recentOk = true;
    try {
      recentOk = await hasRecentUpload(ch.channelId);
    } catch (e) {
      if (String(e.message).includes("quota")) {
        console.error("❌ quotaExceeded (recent-check) → 최근 체크 생략");
        recentOk = true; // 쿼터 부족 시 스킵 처리
      } else {
        recentOk = false;
      }
    }
    if (!recentOk) continue;
    filtered.push(ch);
    if (filtered.length >= MAX_NEW_CHANNELS) break;
  }

  console.log(`[discover] filtered new channels: ${filtered.length}`);

  // upsert
  let up = 0;
  for (const ch of filtered) {
    try {
      await upsertDiscoveredChannel(ch);
      up++;
    } catch (e) {
      console.error("upsert fail:", ch.channelId, e.message);
    }
  }

  console.log(
    `✅ discover_channels done. inserted/updated seeds(channels)=${up}`
  );
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ discover_channels failed:", e);
  process.exit(1);
});

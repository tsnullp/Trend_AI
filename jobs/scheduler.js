// jobs/scheduler.js
// ------------------------------------------------------------
// - 원샷 실행 스케줄러 (한 번 돌고 종료)
// - 시드 기반 적응형 실행 + RSS Fallback
// - 옵션: 사전 Discover(채널 발굴) / 사후 Governor(승격·휴면)
// ------------------------------------------------------------

import "dotenv/config";
import { exec } from "child_process";
import { fileURLToPath } from "url";
import path from "path";
import { connectMongo } from "../models/index.js";
import Seed from "../models/Seed.js";
import KeywordEvent from "../models/KeywordEvent.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ====== 스케줄 파라미터 ======
const WINDOW_HOURS = Number(process.env.SCHED_WINDOW_HOURS || 24);
const PICK_TOP = Number(process.env.SCHED_PICK_TOP || 10);
const MIN_GAP_MINUTES = Number(process.env.SCHED_MIN_GAP_MIN || 120);

// 시드 스코어 가중치
const W_VEL = Number(process.env.SCHED_W_VEL || 0.6);
const W_SENIOR = Number(process.env.SCHED_W_SENIOR || 0.3);
const W_RECENCY = Number(process.env.SCHED_W_RECENCY || 0.1);

// 옵션: Discover / Governor 실행 여부 (기본 off)
const DO_DISCOVER = String(process.env.SCHED_DO_DISCOVER || "false") === "true";
const DO_GOVERN = String(process.env.SCHED_DO_GOVERN || "false") === "true";

// ====== 유틸 ======
function runJob(script, env = {}, args = []) {
  return new Promise((resolve, reject) => {
    const fullPath = path.join(__dirname, "..", script);
    const child = exec(`node "${fullPath}" ${args.join(" ")}`, {
      env: { ...process.env, ...env },
      maxBuffer: 10 * 1024 * 1024,
    });
    child.stdout.on("data", (d) => process.stdout.write(d));
    child.stderr.on("data", (d) => process.stderr.write(d));
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`fail ${script} (${code})`))
    );
  });
}

function hoursAgo(h) {
  const d = new Date();
  d.setHours(d.getHours() - h);
  return d;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ====== 시드 스코어링 ======
async function scoreSeeds() {
  const since = hoursAgo(WINDOW_HOURS);
  const seeds = await Seed.find({ status: "active" }).lean();

  const velAgg = await KeywordEvent.aggregate([
    { $match: { seenAt: { $gte: since } } },
    { $group: { _id: "$seedId", c: { $sum: 1 } } },
  ]);
  const velMap = new Map(velAgg.map((v) => [String(v._id), v.c]));

  const now = Date.now();
  const scored = seeds.map((s) => {
    const vel = velMap.get(String(s._id)) || 0;
    const velScore = clamp01(Math.log10(1 + vel) / 2);
    const seniorScore = clamp01(s.seniorScore ?? 0.5);
    const last = s.lastSeen ? new Date(s.lastSeen).getTime() : 0;
    const ageMin = (now - last) / 60000;
    const recencyScore = clamp01(Math.min(ageMin / 180, 1));
    const score =
      W_VEL * velScore + W_SENIOR * seniorScore + W_RECENCY * recencyScore;
    return { seed: s, score, ageMin };
  });

  const filtered = scored.filter((x) => x.ageMin >= MIN_GAP_MINUTES);
  filtered.sort((a, b) => b.score - a.score);
  return filtered.slice(0, PICK_TOP).map((x) => x.seed);
}

// ====== 메인 ======
async function main() {
  await connectMongo(process.env.MONGO_URI);

  // ---- (옵션) 선행 Discover: 키워드 상위 → 채널 발굴(pending) ----
  if (DO_DISCOVER) {
    console.log("\n[scheduler] run discover_channels (pre)");
    try {
      await runJob("jobs/discover_channels.js");
    } catch (e) {
      console.error(`[scheduler] discover_channels failed: ${e.message}`);
    }
  }

  const targets = await scoreSeeds();
  console.log(
    `[scheduler] pick=${targets.length}/${PICK_TOP} (window=${WINDOW_HOURS}h, minGap=${MIN_GAP_MINUTES}m)`
  );

  // === Fallback: 시드가 0개면 RSS 파이프라인 전체 실행 ===
  if (!targets.length) {
    console.log("\n[scheduler] no seed picked → run RSS pipeline fallback");
    try {
      await runJob("jobs/resolve_channel_ids.js");
      await runJob("jobs/fetch_channel_uploads_rss.js", {
        RSS_CHANNEL_REFRESH_MINUTES:
          process.env.RSS_CHANNEL_REFRESH_MINUTES || "60",
      });
      await runJob("jobs/index_title_events_from_videos.js");
      await runJob("jobs/enrich_videos_stats_light.js");
      await runJob("jobs/enrich_video_metrics.js");
      await runJob("jobs/merge_events.js");
      await runJob("jobs/report_daily.js");
      // ---- (옵션) 후행 Governor: pending → active 승격, 휴면 전환 ----
      if (DO_GOVERN) {
        console.log("\n[scheduler] run seed_governor (post-fallback)");
        await runJob("jobs/seed_governor.js");
      }
    } catch (e) {
      console.error(`[scheduler] RSS fallback failed: ${e.message}`);
    }
    console.log("\n[scheduler] done.");
    process.exit(0);
    return;
  }

  // === 시드 기반 적응형 실행 루프 (API 루트) ===
  for (const s of targets) {
    const label = `${s.text} (${s._id})`;
    console.log(`\n=== ▶ SEED: ${label} ===`);
    const env = { FILTER_SEED_TEXT: s.text };

    try {
      await runJob("jobs/fetch_autocomplete.js", env);
      await runJob("jobs/fetch_video_meta.js", env);
      await runJob("jobs/fetch_comments.js", env);
      await runJob("jobs/merge_events.js");
      await Seed.updateOne({ _id: s._id }, { $set: { lastSeen: new Date() } });
    } catch (e) {
      console.error(`[scheduler] seed failed: ${label} -> ${e.message}`);
    }
  }

  // ---- (옵션) 후행 Governor: pending → active 승격, 휴면 전환 ----
  if (DO_GOVERN) {
    console.log("\n[scheduler] run seed_governor (post-seeds)");
    try {
      await runJob("jobs/seed_governor.js");
    } catch (e) {
      console.error(`[scheduler] seed_governor failed: ${e.message}`);
    }
  }

  console.log("\n[scheduler] done.");
  process.exit(0);
}

await main();

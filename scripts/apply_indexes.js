// scripts/apply_indexes.js
import "dotenv/config";
import mongoose from "mongoose";

async function ensureIndexes(db) {
  // TTL 기간 (일수 → 초)
  const TTL_EVENTS_DAYS = Number(process.env.TTL_EVENTS_DAYS || 60);
  const TTL_REPORT_DAYS = Number(process.env.TTL_REPORT_DAYS || 180);
  const ttlEvents = TTL_EVENTS_DAYS * 24 * 60 * 60;
  const ttlReports = TTL_REPORT_DAYS * 24 * 60 * 60;

  // 안전한 createIndex: 이미 있으면 유지, 없으면 생성
  const create = async (coll, keys, opts = {}) => {
    try {
      await db.collection(coll).createIndex(keys, opts);
      console.log(`✅ ${coll} createIndex`, keys, opts);
    } catch (e) {
      // E11000(dup) 이나 “index already exists”는 무시
      console.warn(
        `↺ ${coll} index hint`,
        keys,
        opts,
        "-",
        e.code || e.message
      );
    }
  };

  // ========== keywords ==========
  // 자주 쓰는 정렬/검색
  await create(
    "keywords",
    { fingerprint: 1 },
    { unique: true, name: "fingerprint_uniq" }
  );
  await create(
    "keywords",
    { seniorScore: -1, sourceCount: -1 },
    { name: "score_src_sort" }
  );
  await create("keywords", { updatedAt: -1 }, { name: "kw_updatedAt_desc" });
  await create("keywords", { domainTags: 1 }, { name: "kw_domainTags" });
  await create("keywords", { text: 1 }, { name: "kw_text" });

  // ========== keyword_events ==========
  // TTL: 오래된 원시 이벤트 자동 삭제
  await create(
    "keyword_events",
    { seenAt: 1 },
    { expireAfterSeconds: ttlEvents, name: "ke_seenAt_TTL" }
  );
  await create(
    "keyword_events",
    { fingerprint: 1, seenAt: -1 },
    { name: "ke_fp_seenAt" }
  );
  await create(
    "keyword_events",
    { source: 1, seenAt: -1 },
    { name: "ke_source_seenAt" }
  );

  // ========== videos ==========
  await create(
    "videos",
    { videoId: 1 },
    { unique: true, name: "videoId_uniq" }
  );
  await create(
    "videos",
    { channelId: 1, publishedAt: -1 },
    { name: "vid_channel_pub" }
  );
  await create("videos", { updatedAt: -1 }, { name: "vid_updatedAt_desc" });
  await create(
    "videos",
    { needsStats: 1, updatedAt: 1 },
    { name: "vid_needsStats_updatedAt" }
  );

  // ========== video_metrics ==========
  await create(
    "video_metrics",
    { videoId: 1 },
    { unique: true, name: "vm_videoId_uniq" }
  );
  await create(
    "video_metrics",
    { channelId: 1, updatedAt: -1 },
    { name: "vm_channel_updatedAt" }
  );
  await create(
    "video_metrics",
    { updatedAt: -1 },
    { name: "vm_updatedAt_desc" }
  );
  await create("video_metrics", { views_48h: -1 }, { name: "vm_views48_desc" });

  // ========== channels ==========
  await create(
    "channels",
    { channelId: 1 },
    { unique: true, name: "ch_id_uniq" }
  );
  await create("channels", { updatedAt: -1 }, { name: "ch_updatedAt_desc" });

  // ========== seeds ==========
  await create("seeds", { text: 1 }, { unique: true, name: "seed_text_uniq" });
  await create(
    "seeds",
    { status: 1, updatedAt: -1 },
    { name: "seed_status_updatedAt" }
  );

  // ========== reports_daily ==========
  await create(
    "reports_daily",
    { date: 1 },
    { unique: true, name: "report_date_uniq" }
  );
  await create(
    "reports_daily",
    { generatedAt: -1 },
    { name: "report_generatedAt_desc" }
  );
  // (선택) 리포트도 오래되면 정리하고 싶다면 TTL 적용
  if (ttlReports > 0) {
    await create(
      "reports_daily",
      { generatedAt: 1 },
      { expireAfterSeconds: ttlReports, name: "report_generatedAt_TTL" }
    );
  }

  console.log("✅ ensureIndexes done.");
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  await ensureIndexes(mongoose.connection.db);
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error("❌ apply_indexes failed:", e);
  process.exit(1);
});

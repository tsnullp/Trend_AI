import mongoose from "./index.js";
const { model } = mongoose;

const VideoMetricsSchema = new mongoose.Schema(
  {
    videoId: { type: String, required: true, unique: true, index: true },

    // 절대값 스냅샷 (누적치 기반에서 계산)
    views_6h: { type: Number, default: 0 },
    views_12h: { type: Number, default: 0 },
    views_24h: { type: Number, default: 0 },
    views_48h: { type: Number, default: 0 },
    views_7d: { type: Number, default: 0 },

    // 파생지표
    velocity: { type: Number, default: 0 }, // (48h-24h)/24
    rel_perf: { type: Number, default: 0 }, // 채널 최근 N개 대비
    VSR: { type: Number, default: 0 }, // views_48h / max(subs, k)
    age_hours: { type: Number, default: 0 },

    // 참조/메타
    channelId: { type: String, index: true },
    subscriberCount: { type: Number, default: 0 },

    updatedAt: { type: Date, default: Date.now },
  },
  { collection: "video_metrics" }
);

VideoMetricsSchema.index({ updatedAt: -1 });

VideoMetricsSchema.pre("save", function (next) {
  this.updatedAt = new Date();
  next();
});

export default model("VideoMetrics", VideoMetricsSchema);

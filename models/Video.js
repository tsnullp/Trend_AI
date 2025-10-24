import mongoose from "./index.js";
const { model } = mongoose;

const VideoSchema = new mongoose.Schema(
  {
    videoId: { type: String, required: true, index: true, unique: true },
    channelId: { type: String, required: true, index: true },
    title: { type: String },
    description: { type: String },
    tags: { type: [String], default: [] },
    publishedAt: { type: Date, index: true },
    viewCount: { type: Number, default: 0 }, // 최근 스냅샷 기준의 뷰(선택)
    likeCount: { type: Number, default: 0 },
    commentCount: { type: Number, default: 0 },
    thumbnails: { type: Object },
    lastSeen: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { collection: "videos" }
);

VideoSchema.index({ channelId: 1, publishedAt: -1 });
VideoSchema.index({ viewCount: -1 });

VideoSchema.pre("save", function (next) {
  this.updatedAt = new Date();
  next();
});

export default model("Video", VideoSchema);

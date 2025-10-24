import mongoose from "./index.js";
const { Schema, model, Types } = mongoose;

const KeywordEventSchema = new Schema(
  {
    text: { type: String, required: true, minlength: 1, maxlength: 300 },
    source: {
      type: String,
      required: true,
      enum: [
        "suggest",
        "chips",
        "title",
        "desc",
        "hashtag",
        "caption",
        "comment",
      ],
      index: true,
    },
    seedId: { type: Types.ObjectId, ref: "Seed", required: true, index: true },
    ref: {
      videoId: { type: String },
      channelId: { type: String },
      url: { type: String },
    },
    processed: { type: Boolean, default: false, index: true },
    eventHash: { type: String, required: true, unique: true, index: true },
    lang: { type: String, default: "ko" },
    region: { type: String, default: "KR" },
    seenAt: { type: Date, required: true, default: Date.now, index: true },
  },
  { timestamps: true, versionKey: false }
);

// 소스/시간, 시드/시간 복합 인덱스
KeywordEventSchema.index({ source: 1, seenAt: -1 });
KeywordEventSchema.index({ seedId: 1, seenAt: -1 });

export default model("KeywordEvent", KeywordEventSchema);

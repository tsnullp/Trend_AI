import mongoose from "./index.js";
const { Schema, model } = mongoose;

const SeedSchema = new Schema(
  {
    text: {
      type: String,
      required: true,
      minlength: 1,
      maxlength: 200,
      trim: true,
    },
    fingerprint: { type: String, required: true, unique: true, index: true }, // 토큰정렬 해시
    domain: [
      {
        type: String,
        enum: [
          "health",
          "finance",
          "lifestyle",
          "digital",
          "mind",
          "education",
          "relationship",
          "wisdom",
          "social",
        ],
      },
    ],
    status: {
      type: String,
      enum: ["active", "paused"],
      default: "active",
      index: true,
    },
    priority: { type: Number, default: 3, min: 1, max: 5, index: true },
    firstSeen: { type: Date, default: Date.now },
    lastSeen: { type: Date, default: Date.now },
    notes: { type: String, maxlength: 500 },
  },
  { timestamps: true, versionKey: false }
);

// 운영 조회 최적화
SeedSchema.index({ status: 1, priority: 1, lastSeen: -1 });

export default model("Seed", SeedSchema);

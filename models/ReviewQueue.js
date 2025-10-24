import mongoose from "./index.js";
const { Schema, model, Types } = mongoose;

const ReviewQueueSchema = new Schema(
  {
    keywordId: {
      type: Types.ObjectId,
      ref: "Keyword",
      required: true,
      index: true,
    },
    text: { type: String, required: true },
    suggested: {
      domainTags: [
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
      seniorScore: { type: Number, min: 0, max: 1 },
      source: { type: String, enum: ["AI", "rule"], default: "AI" },
    },
    status: {
      type: String,
      enum: ["pending", "done"],
      default: "pending",
      index: true,
    },
    createdAt: { type: Date, default: Date.now, index: true },
    reviewedAt: { type: Date },
    reviewedBy: { type: String },
    notes: { type: String, maxlength: 500 },
  },
  { timestamps: true, versionKey: false }
);

ReviewQueueSchema.index({ status: 1, createdAt: -1 });

export default model("ReviewQueue", ReviewQueueSchema);

import mongoose from "./index.js";
const { Schema, model } = mongoose;

const DomainDictSchema = new Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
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
    keywords: [{ type: String, required: true }], // 포함 단어
    negative: [{ type: String, default: [] }], // 제외/오류 패턴
    boost: { type: Number, required: true, default: 1.0, min: 0.1, max: 2.0 },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, versionKey: false }
);

DomainDictSchema.index({ code: 1 }, { unique: true });

export default model("DomainDict", DomainDictSchema);

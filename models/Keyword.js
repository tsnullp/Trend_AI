import mongoose from "./index.js";
const { Schema, model } = mongoose;

const KeywordSchema = new mongoose.Schema(
  {
    text: { type: String },
    fingerprint: { type: String, index: true, unique: true, required: true },
    domainTags: { type: [String], default: [] },
    seniorScore: { type: Number, default: 0 },
    sourceCount: { type: Number, default: 0 },
    lastSeen: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { collection: "keywords" }
);

KeywordSchema.pre("save", function (next) {
  this.updatedAt = new Date();
  next();
});

export default mongoose.model("Keyword", KeywordSchema);

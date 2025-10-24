import mongoose from "./index.js";
const { model } = mongoose;

const ChannelSchema = new mongoose.Schema(
  {
    channelId: { type: String, required: true, index: true, unique: true },
    title: { type: String },
    subscriberCount: { type: Number, default: 0 },
    country: { type: String },
    customUrl: { type: String },
    thumbnails: { type: Object },
    lastSeen: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { collection: "channels" }
);

ChannelSchema.index({ subscriberCount: -1, lastSeen: -1 });

ChannelSchema.pre("save", function (next) {
  this.updatedAt = new Date();
  next();
});

export default model("Channel", ChannelSchema);

// 선택: scripts/apply_extra_indexes.js
import "dotenv/config";
import mongoose from "mongoose";

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;

  await db.collection("videos").createIndex({ videoId: 1 }, { unique: true });
  await db.collection("videos").createIndex({ updatedAt: 1 });
  await db
    .collection("video_metrics")
    .createIndex({ videoId: 1 }, { unique: true });
  await db.collection("video_metrics").createIndex({ channelId: 1 });

  console.log("Extra indexes applied ✅");
  process.exit(0);
};
run().catch((e) => {
  console.error(e);
  process.exit(1);
});

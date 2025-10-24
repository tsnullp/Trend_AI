import mongoose from "mongoose";
import dotenv from "dotenv";

dotenv.config();

(async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    const db = mongoose.connection.db;

    // channels
    await db
      .collection("channels")
      .createIndex({ channelId: 1 }, { unique: true });
    await db
      .collection("channels")
      .createIndex({ subscriberCount: -1, lastSeen: -1 });

    // videos
    await db.collection("videos").createIndex({ videoId: 1 }, { unique: true });
    await db
      .collection("videos")
      .createIndex({ channelId: 1, publishedAt: -1 });
    await db.collection("videos").createIndex({ viewCount: -1 });

    // video_metrics
    await db
      .collection("video_metrics")
      .createIndex({ videoId: 1 }, { unique: true });
    await db.collection("video_metrics").createIndex({ updatedAt: -1 });
    await db.collection("video_metrics").createIndex({ channelId: 1 });

    console.log("✅ Video collections indexes applied successfully");
    process.exit(0);
  } catch (e) {
    console.error("❌ Index creation failed:", e);
    process.exit(1);
  }
})();

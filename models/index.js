import mongoose from "mongoose";

export async function connectMongo(uri = process.env.MONGO_URI) {
  if (!uri) throw new Error("MONGO_URI is required");
  if (mongoose.connection.readyState === 1) return mongoose.connection;

  mongoose.set("strictQuery", true);

  await mongoose.connect(uri, {
    dbName: "ai_trend",
    autoIndex: true, // 초기 개발 단계: true (운영 전환 시 false 권장)
    maxPoolSize: 10,
  });

  mongoose.connection.on("error", (e) => console.error("[Mongo]", e));
  mongoose.connection.once("open", () => console.log("[Mongo] connected"));

  return mongoose.connection;
}

export default mongoose;

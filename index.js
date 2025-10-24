// /index.js
import { exec } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 실행할 job 목록 (순서 중요)
const jobs = [
  "jobs/fetch_autocomplete.js",
  "jobs/fetch_video_meta.js",
  "jobs/fetch_comments.js",
  "jobs/merge_events.js",
  "jobs/report_daily.js",
];

// 각 job을 순차적으로 실행
async function runJobsSequentially() {
  for (const job of jobs) {
    await runJob(job);
  }
  console.log("\n✅ 모든 작업이 완료되었습니다!");
}

function runJob(script) {
  return new Promise((resolve, reject) => {
    const fullPath = path.join(__dirname, script);
    console.log(`\n🚀 실행 시작: ${script}`);

    const child = exec(`node "${fullPath}"`, { maxBuffer: 10 * 1024 * 1024 });

    child.stdout.on("data", (data) => process.stdout.write(data));
    child.stderr.on("data", (data) => process.stderr.write(data));

    child.on("exit", (code) => {
      if (code === 0) {
        console.log(`✅ 완료: ${script}`);
        resolve();
      } else {
        console.error(`❌ 실패 (${code}): ${script}`);
        reject(new Error(`Job failed: ${script}`));
      }
    });
  });
}

// 메인 실행
runJobsSequentially().catch((err) => {
  console.error("❗ 파이프라인 실행 중 오류:", err);
  process.exit(1);
});

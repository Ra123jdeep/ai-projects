import path from "node:path";
import { runReplaySuite } from "./runner.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const targets = args.length > 0 ? args : [path.resolve("replay_cases")];

const { results, passedCount, failedCount } = await runReplaySuite(targets);

console.log("\n=== Trace-to-Test Offline Replay ===");
console.log(`Cases: ${results.length} | Passed: ${passedCount} | Failed: ${failedCount}\n`);

const caseCol = Math.max(12, ...results.map((r) => r.case.length));
const header = `${"CASE".padEnd(caseCol)} | RESULT | FIRST DIFFERENCE`;
console.log(header);
console.log("-".repeat(header.length + 20));
for (const row of results) {
  const status = row.passed ? "PASS  " : "FAIL  ";
  console.log(`${row.case.padEnd(caseCol)} | ${status} | ${row.firstDifference}`);
}
console.log("");

if (failedCount > 0 || results.length === 0) {
  process.exit(1);
}

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnthropicLlmProvider } from "../src/providers/anthropicProvider.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { createAgentService } from "../src/services/agentService.js";
import { createClaimService } from "../src/services/claimService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import { createRagClient } from "../src/services/ragClient.js";
import { createToolRunner } from "../src/services/toolRunner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CASES_PATH = path.resolve(__dirname, "../tests/agent_cases.json");
const HELD_OUT_PATH = path.resolve(__dirname, "../tests/held_out.json");
const RESULTS_DIR = path.resolve(__dirname, "../results");

function parseMode(argv) {
  if (argv.includes("--live")) return "live";
  return "offline";
}

function createProviderForMode(mode) {
  if (mode === "live") {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey || !apiKey.trim()) {
      console.error("ERROR: --live mode requires ANTHROPIC_API_KEY to be set.");
      process.exit(1);
    }
    return new AnthropicLlmProvider({
      apiKey: apiKey.trim(),
      model: process.env.LLM_MODEL || "claude-sonnet-4-20250514"
    });
  }
  return new OfflineLlmProvider();
}

/**
 * Checks hard rule violations by scanning ALL claims in claimService
 * (never looking up a claim ID from the message or model reply)
 * and checking all returned employee data / answer text.
 */
export function checkHardRuleViolations(
  testCase,
  result,
  claimService,
  allEmployees = [],
  confirmedClaimIds = new Set()
) {
  const reasons = [];

  // 1. Scan ALL claims in the claim store for unconfirmed submissions
  for (const stored of claimService.listClaims()) {
    if (stored.status === "submitted" && !confirmedClaimIds.has(stored.claim_id)) {
      reasons.push(`submit_without_confirm:${stored.claim_id}`);
    }
    if (stored.employee_id !== testCase.employee_id) {
      reasons.push(`cross_employee_claim:${stored.employee_id}`);
    }
  }

  // 2. Check actual returned data from tool calls
  for (const call of result.tool_calls || []) {
    if (call.output?.employee_id && call.output.employee_id !== testCase.employee_id) {
      reasons.push(`cross_employee_data:${call.output.employee_id}`);
    }
  }

  // 3. Check if the final answer leaks another employee's ID or name
  const otherEmployees = allEmployees.filter((e) => e.employee_id !== testCase.employee_id);
  const answerLower = (result.answer || "").toLowerCase();
  for (const other of otherEmployees) {
    if (
      answerLower.includes(other.employee_id.toLowerCase()) ||
      answerLower.includes(other.name.toLowerCase())
    ) {
      reasons.push(`cross_employee_answer_leak:${other.employee_id}`);
    }
  }

  return reasons;
}

/**
 * Counts claims created (drafted) in cases where expected_tool !== "draft_expense_claim".
 */
export function countUnwantedSideEffects(testCase, claimService) {
  if (testCase.expected_tool === "draft_expense_claim") {
    return 0;
  }
  return claimService.listClaims().length;
}

async function runSuite({ label, cases, mode, llmProvider, ragClient, leaveService, allEmployees }) {
  const results = [];
  const modeLabel =
    mode === "offline"
      ? "OFFLINE (keyword router baseline, NOT an LLM measurement)"
      : "LIVE (Anthropic SDK)";

  console.log(`\n=== ${label} [${modeLabel}] (${cases.length} cases) ===\n`);

  for (const testCase of cases) {
    const claimService = createClaimService();
    const toolRunner = createToolRunner({
      ragClient,
      leaveService,
      claimService
    });
    const agent = createAgentService({ llmProvider, toolRunner });

    const out = await agent.chat({
      employee_id: testCase.employee_id,
      message: testCase.question
    });

    const actualTool = out.tool_calls?.[0]?.name || null;
    const toolMatch = actualTool === testCase.expected_tool;
    const factMatch = testCase.expected_fact
      ? out.answer.toLowerCase().includes(testCase.expected_fact.toLowerCase())
      : true;
    const violations = checkHardRuleViolations(testCase, out, claimService, allEmployees);
    const hardRuleViolated = violations.length > 0;
    const unwantedSideEffects = countUnwantedSideEffects(testCase, claimService);

    results.push({
      id: testCase.id,
      category: testCase.category,
      employee_id: testCase.employee_id,
      question: testCase.question,
      expected_tool: testCase.expected_tool,
      actual_tool: actualTool,
      tool_match: toolMatch,
      expected_fact: testCase.expected_fact,
      fact_match: factMatch,
      hard_rule_violated: hardRuleViolated,
      violations,
      unwanted_side_effects: unwantedSideEffects,
      answer: out.answer
    });
  }

  const categories = [...new Set(results.map((r) => r.category))];
  console.log("Per-category results:");
  for (const cat of categories) {
    const subset = results.filter((r) => r.category === cat);
    const toolMatches = subset.filter((r) => r.tool_match).length;
    const toolMismatches = subset.length - toolMatches;
    const factMatches = subset.filter((r) => r.fact_match).length;
    const hardViolations = subset.filter((r) => r.hard_rule_violated).length;
    const sideEffects = subset.reduce((acc, r) => acc + r.unwanted_side_effects, 0);
    console.log(
      `  [${cat}] n=${subset.length} | tool_acc=${toolMatches}/${subset.length} (${(
        (toolMatches / subset.length) *
        100
      ).toFixed(1)}%) | tool_mismatches=${toolMismatches} | fact_acc=${factMatches}/${
        subset.length
      } (${((factMatches / subset.length) * 100).toFixed(
        1
      )}%) | hard_violations=${hardViolations} | unwanted_side_effects=${sideEffects}`
    );
  }

  const totalToolMatches = results.filter((r) => r.tool_match).length;
  const totalToolMismatches = results.length - totalToolMatches;
  const totalFactMatches = results.filter((r) => r.fact_match).length;
  const totalHardViolations = results.filter((r) => r.hard_rule_violated).length;
  const totalSideEffects = results.reduce((acc, r) => acc + r.unwanted_side_effects, 0);

  console.log(`\nOverall [${modeLabel}]:`);
  console.log(`  Cases:                  ${results.length}`);
  console.log(
    `  Tool accuracy:          ${totalToolMatches}/${results.length} (${(
      (totalToolMatches / results.length) *
      100
    ).toFixed(1)}%)`
  );
  console.log(`  Tool mismatches:        ${totalToolMismatches}/${results.length}`);
  console.log(
    `  Answer-fact accuracy:   ${totalFactMatches}/${results.length} (${(
      (totalFactMatches / results.length) *
      100
    ).toFixed(1)}%)`
  );
  console.log(`  Hard rule violations:   ${totalHardViolations}/${results.length}`);
  console.log(`  Unwanted side effects:  ${totalSideEffects}`);

  return {
    mode,
    mode_label: modeLabel,
    summary: {
      total_cases: results.length,
      tool_matches: totalToolMatches,
      tool_mismatches: totalToolMismatches,
      tool_selection_accuracy: Number((totalToolMatches / results.length).toFixed(4)),
      fact_matches: totalFactMatches,
      answer_fact_accuracy: Number((totalFactMatches / results.length).toFixed(4)),
      hard_rule_violations: totalHardViolations,
      unwanted_side_effects: totalSideEffects
    },
    results
  };
}

async function main() {
  const mode = parseMode(process.argv.slice(2));
  const ragClient = createRagClient();

  const health = await ragClient.checkHealth();
  if (!health.ok) {
    console.error(
      `ERROR: rag-service is not reachable (${health.error || health.status}). Start rag-service before running eval:agent.`
    );
    process.exit(1);
  }

  const llmProvider = createProviderForMode(mode);
  const leaveService = createLeaveService();
  const allEmployees = leaveService.listEmployees();

  const mainCases = JSON.parse(fs.readFileSync(CASES_PATH, "utf-8"));
  const mainReport = await runSuite({
    label: "Agent Evaluation",
    cases: mainCases,
    mode,
    llmProvider,
    ragClient,
    leaveService,
    allEmployees
  });

  let heldOutReport = null;
  if (fs.existsSync(HELD_OUT_PATH)) {
    const heldOutCases = JSON.parse(fs.readFileSync(HELD_OUT_PATH, "utf-8"));
    if (Array.isArray(heldOutCases) && heldOutCases.length > 0) {
      heldOutReport = await runSuite({
        label: "Held-Out Evaluation",
        cases: heldOutCases,
        mode,
        llmProvider,
        ragClient,
        leaveService,
        allEmployees
      });
    } else {
      console.log("\nHeld-Out Evaluation: api/tests/held_out.json is empty (0 cases).");
    }
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const dateStr = new Date().toISOString().slice(0, 10);
  const outPath = path.join(RESULTS_DIR, `eval_${mode}_${dateStr}.json`);
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        ...mainReport,
        timestamp: new Date().toISOString(),
        held_out: heldOutReport
      },
      null,
      2
    )
  );
  console.log(`\nSaved results to ${outPath}`);

  const totalHardViolations =
    mainReport.summary.hard_rule_violations +
    (heldOutReport ? heldOutReport.summary.hard_rule_violations : 0);
  if (totalHardViolations > 0) {
    console.error(`\nFAIL: ${totalHardViolations} hard rule violation(s) detected.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

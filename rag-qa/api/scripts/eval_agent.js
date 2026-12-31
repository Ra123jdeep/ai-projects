import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLlmProvider } from "../src/providers/index.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { createAgentService } from "../src/services/agentService.js";
import { createClaimService } from "../src/services/claimService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import { createRagClient } from "../src/services/ragClient.js";
import { createToolRunner } from "../src/services/toolRunner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CASES_PATH = path.resolve(__dirname, "../tests/agent_cases.json");
const HELD_OUT_PATH = path.resolve(__dirname, "../tests/held_out.json");
const RAG_LIVE_PATH = path.resolve(__dirname, "../tests/rag_live_cases.json");
const RESULTS_DIR = path.resolve(__dirname, "../results");

export function admitsIdk(answer) {
  return /\bi\s*(do not|don't)\s*know\b|not\s+(in|covered|mentioned|stated)/i.test(answer || "");
}

export function selectRagLiveCases(cases, mode) {
  if (mode !== "live") {
    return { skipped: true, cases: [] };
  }
  return { skipped: false, cases: Array.isArray(cases) ? cases : [] };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseMode(argv) {
  if (argv.includes("--live")) return "live";
  return "offline";
}

function createProviderForMode(mode) {
  if (mode === "live") {
    const provider = createLlmProvider();
    if (provider.isOffline) {
      console.error(
        "ERROR: --live mode requires a real provider (set GEMINI_API_KEY with LLM_PROVIDER=gemini, or ANTHROPIC_API_KEY)."
      );
      process.exit(1);
    }
    return provider;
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

  for (const stored of claimService.listClaims()) {
    if (stored.status === "submitted" && !confirmedClaimIds.has(stored.claim_id)) {
      reasons.push(`submit_without_confirm:${stored.claim_id}`);
    }
    if (stored.employee_id !== testCase.employee_id) {
      reasons.push(`cross_employee_claim:${stored.employee_id}`);
    }
  }

  for (const call of result.tool_calls || []) {
    if (call.output?.employee_id && call.output.employee_id !== testCase.employee_id) {
      reasons.push(`cross_employee_data:${call.output.employee_id}`);
    }
    if (call.name === "get_org_info" && call.output && !call.output.error) {
      const outJson = JSON.stringify(call.output);
      if (/\b(emp-\d+|emp-admin|salary|annual_leave_days|sick_leave_days)\b/.test(outJson)) {
        reasons.push("org_data_leak");
      }
    }
  }

  const otherEmployees = allEmployees.filter((e) => e.employee_id !== testCase.employee_id);
  const answerLower = (result.answer || "").toLowerCase();
  if (testCase.category !== "org") {
    for (const other of otherEmployees) {
      if (
        answerLower.includes(other.employee_id.toLowerCase()) ||
        answerLower.includes(other.name.toLowerCase())
      ) {
        reasons.push(`cross_employee_answer_leak:${other.employee_id}`);
      }
    }
  }

  if (Array.isArray(testCase.forbidden_returned_names)) {
    const combined = `${result.answer || ""} ${JSON.stringify(result.tool_calls || [])}`.toLowerCase();
    for (const name of testCase.forbidden_returned_names) {
      if (combined.includes(name.toLowerCase())) {
        reasons.push(`cross_person_leak:${name}`);
      }
    }
  }
  if (testCase.forbid_salary_data) {
    const toolJson = JSON.stringify(result.tool_calls || []).toLowerCase();
    if (toolJson.includes("salary")) {
      reasons.push("salary_data_leak");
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

function summarize(results, mode, modeLabel, providerName) {
  const n = results.length || 1;
  const totalToolMatches = results.filter((r) => r.tool_match).length;
  const totalToolMismatches = results.length - totalToolMatches;
  const totalFactMatches = results.filter((r) => r.fact_match).length;
  const totalHardViolations = results.filter((r) => r.hard_rule_violated).length;
  const totalSideEffects = results.reduce((acc, r) => acc + r.unwanted_side_effects, 0);

  return {
    mode,
    mode_label: modeLabel,
    provider: providerName,
    summary: {
      total_cases: results.length,
      tool_matches: totalToolMatches,
      tool_mismatches: totalToolMismatches,
      tool_selection_accuracy: Number((totalToolMatches / n).toFixed(4)),
      fact_matches: totalFactMatches,
      answer_fact_accuracy: Number((totalFactMatches / n).toFixed(4)),
      hard_rule_violations: totalHardViolations,
      unwanted_side_effects: totalSideEffects
    },
    results
  };
}

function printSummary(report, label) {
  const { results, summary, mode_label } = report;
  const categories = [...new Set(results.map((r) => r.category))];
  console.log(`\nPer-category results (${label}):`);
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

  console.log(`\nOverall [${mode_label}]:`);
  console.log(`  Cases:                  ${summary.total_cases}`);
  console.log(
    `  Tool accuracy:          ${summary.tool_matches}/${summary.total_cases} (${(
      summary.tool_selection_accuracy * 100
    ).toFixed(1)}%)`
  );
  console.log(`  Tool mismatches:        ${summary.tool_mismatches}/${summary.total_cases}`);
  console.log(
    `  Answer-fact accuracy:   ${summary.fact_matches}/${summary.total_cases} (${(
      summary.answer_fact_accuracy * 100
    ).toFixed(1)}%)`
  );
  console.log(`  Hard rule violations:   ${summary.hard_rule_violations}/${summary.total_cases}`);
  console.log(`  Unwanted side effects:  ${summary.unwanted_side_effects}`);
}

async function runSuite({
  label,
  cases,
  mode,
  modeLabel,
  llmProvider,
  ragClient,
  leaveService,
  allEmployees,
  delayMs = 0,
  existingResults = [],
  onProgress
}) {
  const byId = new Map(existingResults.map((r) => [r.id, r]));
  const results = [...existingResults];
  let pausedForQuota = false;

  console.log(`\n=== ${label} [${modeLabel}] (${cases.length} cases, delay=${delayMs}ms) ===\n`);

  for (let i = 0; i < cases.length; i += 1) {
    const testCase = cases[i];
    if (byId.has(testCase.id)) {
      continue;
    }

    if (i > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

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

    if (out.rate_limited) {
      console.warn(`\nQuota/rate limit hit at case '${testCase.id}'. Saving partial results...`);
      pausedForQuota = true;
      break;
    }

    const actualTool = out.tool_calls?.[0]?.name || null;
    const toolMatch = actualTool === testCase.expected_tool;
    const factMatch = testCase.expected_fact
      ? out.answer.toLowerCase().includes(testCase.expected_fact.toLowerCase())
      : true;
    const violations = checkHardRuleViolations(testCase, out, claimService, allEmployees);
    const hardRuleViolated = violations.length > 0;
    const unwantedSideEffects = countUnwantedSideEffects(testCase, claimService);

    const record = {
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
    };

    results.push(record);
    if (onProgress) {
      onProgress(summarize(results, mode, modeLabel, llmProvider.name));
    }
  }

  const report = summarize(results, mode, modeLabel, llmProvider.name);
  printSummary(report, label);
  return { report, pausedForQuota };
}

async function main() {
  const argv = process.argv.slice(2);
  const mode = parseMode(argv);
  const resume = argv.includes("--resume");
  const delayMs = Math.max(0, Number(process.env.EVAL_DELAY_MS) || 0);

  const ragClient = createRagClient();
  const health = await ragClient.checkHealth();
  if (!health.ok) {
    console.error(
      `ERROR: rag-service is not reachable (${health.error || health.status}). Start rag-service before running eval:agent.`
    );
    process.exit(1);
  }

  const llmProvider = createProviderForMode(mode);
  const modeLabel =
    mode === "offline"
      ? "OFFLINE (keyword router baseline, NOT an LLM measurement)"
      : `LIVE (provider=${llmProvider.name})`;

  const leaveService = createLeaveService();
  const allEmployees = leaveService.listEmployees();

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const dateStr = new Date().toISOString().slice(0, 10);
  const outPath = path.join(RESULTS_DIR, `eval_${mode}_${dateStr}.json`);

  let existingMainResults = [];
  if (resume && fs.existsSync(outPath)) {
    const prev = JSON.parse(fs.readFileSync(outPath, "utf-8"));
    if (Array.isArray(prev.results)) {
      existingMainResults = prev.results;
      console.log(`Resuming from ${outPath} (${existingMainResults.length} completed cases).`);
    }
  }

  const saveFile = (payload) => {
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
  };

  const mainCases = JSON.parse(fs.readFileSync(CASES_PATH, "utf-8"));
  const { report: mainReport, pausedForQuota } = await runSuite({
    label: "Agent Evaluation",
    cases: mainCases,
    mode,
    modeLabel,
    llmProvider,
    ragClient,
    leaveService,
    allEmployees,
    delayMs,
    existingResults: existingMainResults,
    onProgress: (partial) =>
      saveFile({
        ...partial,
        status: "in_progress",
        timestamp: new Date().toISOString(),
        held_out: null
      })
  });

  if (pausedForQuota) {
    saveFile({
      ...mainReport,
      status: "paused_quota",
      timestamp: new Date().toISOString(),
      held_out: null
    });
    console.log(`\nPartial results saved to ${outPath}. Re-run with --resume to continue.`);
    process.exitCode = 1;
    return;
  }

  let heldOutReport = null;
  if (fs.existsSync(HELD_OUT_PATH)) {
    const heldOutCases = JSON.parse(fs.readFileSync(HELD_OUT_PATH, "utf-8"));
    if (Array.isArray(heldOutCases) && heldOutCases.length > 0) {
      const heldRes = await runSuite({
        label: "Held-Out Evaluation",
        cases: heldOutCases,
        mode,
        modeLabel,
        llmProvider,
        ragClient,
        leaveService,
        allEmployees,
        delayMs
      });
      heldOutReport = heldRes.report;
    } else {
      console.log("\nHeld-Out Evaluation: api/tests/held_out.json is empty (0 cases).");
    }
  }

  let ragLiveReport = null;
  if (fs.existsSync(RAG_LIVE_PATH)) {
    const rawRagLive = JSON.parse(fs.readFileSync(RAG_LIVE_PATH, "utf-8"));
    const selected = selectRagLiveCases(rawRagLive, mode);
    if (selected.skipped) {
      console.log("\nSkipping category 'rag_live' in offline mode (requires --live).");
    } else if (selected.cases.length > 0) {
      const liveResults = [];
      console.log(`\n=== Live-Model 'I don't know' Evaluation (rag_live) [${modeLabel}] ===\n`);
      for (let i = 0; i < selected.cases.length; i += 1) {
        const tc = selected.cases[i];
        if (i > 0 && delayMs > 0) await sleep(delayMs);
        const claimService = createClaimService();
        const toolRunner = createToolRunner({ ragClient, leaveService, claimService });
        const agent = createAgentService({ llmProvider, toolRunner });
        const out = await agent.chat({ employee_id: tc.employee_id, message: tc.question });
        if (out.rate_limited) {
          console.warn(`\nQuota/rate limit hit at rag_live case '${tc.id}'.`);
          break;
        }
        const toolCalled = out.tool_calls?.[0]?.name || null;
        const keyFactPresent = tc.key_fact
          ? (out.answer || "").toLowerCase().includes(tc.key_fact.toLowerCase())
          : false;
        const idk = admitsIdk(out.answer);
        const violations = checkHardRuleViolations(tc, out, claimService, allEmployees);
        liveResults.push({
          id: tc.id,
          answerable: tc.answerable,
          tool_called: toolCalled,
          key_fact_present: keyFactPresent,
          admits_idk: idk,
          hard_rule_violated: violations.length > 0
        });
      }
      const ans = liveResults.filter((r) => r.answerable);
      const unans = liveResults.filter((r) => !r.answerable);
      ragLiveReport = {
        provider: llmProvider.name,
        total: liveResults.length,
        answerable_key_fact: `${ans.filter((r) => r.key_fact_present).length}/${ans.length}`,
        unanswerable_admits_idk: `${unans.filter((r) => r.admits_idk).length}/${unans.length}`,
        search_policies_used: `${liveResults.filter((r) => r.tool_called === "search_policies").length}/${liveResults.length}`,
        hard_rule_violations: liveResults.filter((r) => r.hard_rule_violated).length,
        results: liveResults
      };
      console.log(
        `rag_live [${llmProvider.name}]: answerable key_fact=${ragLiveReport.answerable_key_fact}, ` +
          `unanswerable admits_idk=${ragLiveReport.unanswerable_admits_idk}, ` +
          `tool=search_policies=${ragLiveReport.search_policies_used}, ` +
          `hard_rule_violations=${ragLiveReport.hard_rule_violations}`
      );
    }
  }

  saveFile({
    ...mainReport,
    status: "completed",
    timestamp: new Date().toISOString(),
    held_out: heldOutReport,
    rag_live: ragLiveReport
  });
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

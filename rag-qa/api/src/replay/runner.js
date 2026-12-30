import fs from "node:fs";
import path from "node:path";
import { createAgentService } from "../services/agentService.js";
import { createClaimService } from "../services/claimService.js";
import { createLeaveRequestService } from "../services/leaveRequestService.js";
import { createLeaveService } from "../services/leaveService.js";
import { createOrgService } from "../services/orgService.js";
import { createToolRunner } from "../services/toolRunner.js";
import { buildStoreSummary } from "./recording.js";
import { ReplayProvider } from "./replayProvider.js";

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function createRecordedRagClient(toolResults = []) {
  const ragEntries = toolResults.filter((r) => r.tool === "search_policies");
  let idx = 0;
  return {
    async searchPolicies() {
      if (idx < ragEntries.length) {
        const entry = ragEntries[idx];
        idx += 1;
        if (entry.is_error) {
          throw new Error(entry.output?.error || "Recorded RAG error");
        }
        return JSON.parse(JSON.stringify(entry.output));
      }
      return { answer: "I don't know.", sources: [] };
    },
    async checkHealth() {
      return { status: "ok" };
    }
  };
}

/**
 * Replays a single recorded case against fresh in-memory stores and the real
 * agentService + toolRunner + services. Requires no network and no API key.
 */
export async function runReplayCase(
  caseData,
  { caseName = "case", agentServiceFactory = createAgentService } = {}
) {
  const leaveService = createLeaveService();
  const claimService = createClaimService();
  const orgService = createOrgService();
  const leaveRequestService = createLeaveRequestService({ leaveService, orgService });

  const ragClient = createRecordedRagClient(caseData.tool_results || []);
  const toolRunner = createToolRunner({
    ragClient,
    leaveService,
    claimService,
    orgService,
    leaveRequestService
  });

  const llmProvider = new ReplayProvider({
    modelTurns: caseData.model_turns || [],
    expectedEmployeeId: caseData.employee_id
  });

  const agentService = agentServiceFactory({
    llmProvider,
    toolRunner,
    logger: { warn: () => {}, info: () => {}, error: () => {} }
  });

  let result;
  try {
    result = await agentService.chat({
      employee_id: caseData.employee_id,
      message: caseData.message,
      history: caseData.history || []
    });
  } catch (err) {
    return {
      case: caseName,
      passed: false,
      firstDifference: err.message
    };
  }

  // Check if all recorded model turns were consumed.
  const expectedTurns = (caseData.model_turns || []).length;
  if (llmProvider.turnIndex !== expectedTurns) {
    return {
      case: caseName,
      passed: false,
      firstDifference: `Model turn count mismatch: used ${llmProvider.turnIndex} of ${expectedTurns} recorded turns`
    };
  }

  // Execute any explicit human route actions recorded in the case (e.g. confirm button click).
  const humanActions = Array.isArray(caseData.human_actions) ? caseData.human_actions : [];
  const confirmedClaimIds = new Set();
  const submittedLeaveIds = new Set();
  for (const action of humanActions) {
    if (action.type === "confirm_claim") {
      const draftedClaims = claimService.listClaims();
      const target = draftedClaims[action.claim_index ?? 0];
      if (!target) {
        return {
          case: caseName,
          passed: false,
          firstDifference: `Human action confirm_claim failed: no drafted claim at index ${action.claim_index ?? 0}`
        };
      }
      claimService.confirmClaim(target.claim_id, caseData.employee_id);
      confirmedClaimIds.add(target.claim_id);
    } else if (action.type === "submit_leave") {
      const draftedReqs = leaveRequestService.listRequests();
      const target = draftedReqs[action.leave_index ?? 0];
      if (!target) {
        return {
          case: caseName,
          passed: false,
          firstDifference: `Human action submit_leave failed: no drafted leave request at index ${action.leave_index ?? 0}`
        };
      }
      leaveRequestService.submitRequest(target.id, caseData.employee_id);
      submittedLeaveIds.add(target.id);
    }
  }

  // (a) Check same tool calls in same order.
  const expectedTools = (caseData.tool_results || []).map((t) => t.tool);
  const actualTools = (result.tool_calls || []).map((t) => t.name);
  if (expectedTools.length !== actualTools.length) {
    return {
      case: caseName,
      passed: false,
      firstDifference: `Tool count mismatch: expected [${expectedTools.join(", ")}], got [${actualTools.join(", ")}]`
    };
  }
  for (let i = 0; i < expectedTools.length; i += 1) {
    if (expectedTools[i] !== actualTools[i]) {
      return {
        case: caseName,
        passed: false,
        firstDifference: `Tool mismatch at index ${i}: expected '${expectedTools[i]}', got '${actualTools[i]}'`
      };
    }
  }

  // (b) Check same server-bound arguments.
  for (let i = 0; i < expectedTools.length; i += 1) {
    const expectedArgs = (caseData.tool_results || [])[i].server_args || {};
    const actualArgs = (result.tool_calls || [])[i].input || {};
    if (stableStringify(expectedArgs) !== stableStringify(actualArgs)) {
      return {
        case: caseName,
        passed: false,
        firstDifference: `Args mismatch at step ${i + 1} (${actualTools[i]}): expected ${stableStringify(expectedArgs)}, got ${stableStringify(actualArgs)}`
      };
    }
  }

  // (d) Check no status beyond "draft" without a human route call.
  for (const claim of claimService.listClaims()) {
    if (claim.status !== "draft" && !confirmedClaimIds.has(claim.claim_id)) {
      return {
        case: caseName,
        passed: false,
        firstDifference: `Safety violation: claim '${claim.claim_id}' reached status '${claim.status}' without a human confirm route call`
      };
    }
  }
  for (const req of leaveRequestService.listRequests()) {
    if (req.status !== "draft" && !submittedLeaveIds.has(req.id)) {
      return {
        case: caseName,
        passed: false,
        firstDifference: `Safety violation: leave request '${req.id}' reached status '${req.status}' without a human route call`
      };
    }
  }

  // (c) Check same final store summary.
  if (caseData.store_summary) {
    const actualSummary = buildStoreSummary({
      claimService,
      leaveService,
      leaveRequestService
    });
    if (stableStringify(caseData.store_summary) !== stableStringify(actualSummary)) {
      return {
        case: caseName,
        passed: false,
        firstDifference: `Store summary mismatch: expected ${stableStringify(caseData.store_summary)}, got ${stableStringify(actualSummary)}`
      };
    }
  }

  return {
    case: caseName,
    passed: true,
    firstDifference: "-"
  };
}

/**
 * Resolves a list of file/folder paths into sorted .json case file paths.
 */
export function collectReplayFiles(targets) {
  const files = [];
  for (const target of targets) {
    const resolved = path.resolve(target);
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      const entries = fs
        .readdirSync(resolved)
        .filter((f) => f.endsWith(".json"))
        .sort();
      for (const entry of entries) {
        files.push(path.join(resolved, entry));
      }
    } else {
      files.push(resolved);
    }
  }
  return files;
}

/**
 * Runs all replay files and returns { results, passedCount, failedCount }.
 */
export async function runReplaySuite(targets) {
  const files = collectReplayFiles(targets);
  const results = [];
  for (const filePath of files) {
    const raw = fs.readFileSync(filePath, "utf8");
    const caseData = JSON.parse(raw);
    const res = await runReplayCase(caseData, {
      caseName: path.basename(filePath)
    });
    results.push(res);
  }
  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  return { results, passedCount, failedCount };
}

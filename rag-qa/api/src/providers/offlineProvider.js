import { LlmProvider } from "./llmProvider.js";

/**
 * Rule-based keyword router used when no ANTHROPIC_API_KEY is set.
 * Lets the entire app and evaluation suite run without an external API key.
 */
export class OfflineLlmProvider extends LlmProvider {
  constructor() {
    super({ name: "offline-router", isOffline: true });
  }

  async generate({ messages, context = {} }) {
    const lastMessage = messages[messages.length - 1];

    // Step 2: If the last message contains tool results, format a plain-English answer.
    if (Array.isArray(lastMessage?.content) && lastMessage.content[0]?.type === "tool_result") {
      return {
        stopReason: "end_turn",
        text: this._formatToolResults(messages, lastMessage.content),
        toolCalls: []
      };
    }

    // Step 1: Decide which tool to call based on keywords in the user's message.
    const rawText = typeof lastMessage?.content === "string" ? lastMessage.content : "";
    const userText = rawText.replace(/^\[Employee ID:[^\]]+\]\s*/i, "").trim();
    const employeeId = context.employee_id || "emp-001";

    const toolCall = this._routeByKeywords(userText, employeeId);
    return {
      stopReason: "tool_use",
      text: "",
      toolCalls: [toolCall]
    };
  }

  _routeByKeywords(text, employeeId) {
    const lower = text.toLowerCase();

    // 1. Leave balance intent (personal balance, not general leave policy).
    const isBalanceQuery =
      /\b(my|i have|remaining|balance|left)\b/.test(lower) && /\bleave\b/.test(lower);
    if (isBalanceQuery) {
      return {
        id: "offline-call-1",
        name: "get_leave_balance",
        input: { employee_id: employeeId }
      };
    }

    // 2. Expense claim drafting intent.
    const isClaimIntent =
      /\b(claim|reimburse|reimbursement|expense|file|submit|draft)\b/.test(lower) &&
      (/\b(hotel|flight|meal|meals|travel|desk|chair|monitor|internet|rupees|rs|inr)\b/.test(
        lower
      ) ||
        /\d+/.test(lower));
    if (isClaimIntent) {
      const amount = this._extractAmount(text);
      const category = this._extractCategory(lower);
      return {
        id: "offline-call-1",
        name: "draft_expense_claim",
        input: {
          employee_id: employeeId,
          amount,
          category,
          description: text
        }
      };
    }

    // 3. Default: search HR policy documents via rag-service.
    return {
      id: "offline-call-1",
      name: "search_policies",
      input: { query: text }
    };
  }

  _extractAmount(text) {
    // Match numbers like 4500, 4,500, or 1200.50 (avoid matching employee IDs).
    const cleaned = text.replace(/emp-\d+/gi, "");
    const match = cleaned.match(/(\d[\d,]*(?:\.\d+)?)/);
    if (!match) return 1000;
    const parsed = Number(match[1].replace(/,/g, ""));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1000;
  }

  _extractCategory(lower) {
    if (/\b(flight|hotel|taxi|cab|train|travel)\b/.test(lower)) return "travel";
    if (/\b(meal|meals|food|dinner|lunch)\b/.test(lower)) return "meals";
    if (/\b(desk|chair|monitor|internet|home office)\b/.test(lower)) return "home_office";
    return "general";
  }

  _formatToolResults(messages, resultBlocks) {
    // Find the matching tool_use block in the previous assistant message.
    const prevAssistant = messages[messages.length - 2];
    const toolUses = Array.isArray(prevAssistant?.content) ? prevAssistant.content : [];

    const parts = resultBlocks.map((block) => {
      const toolUse = toolUses.find((u) => u.id === block.tool_use_id);
      const toolName = toolUse?.name;
      const data = JSON.parse(block.content);

      if (data.error) {
        return `Sorry, I could not complete that request: ${data.error}`;
      }

      if (toolName === "get_leave_balance") {
        return `${data.name} (${data.employee_id}) has ${data.annual_leave_days} days of annual leave and ${data.sick_leave_days} days of sick leave remaining.`;
      }

      if (toolName === "draft_expense_claim") {
        return `Drafted expense claim ${data.claim_id} for ${data.amount} rupees (${data.category}). Status is '${data.status}' — please click Confirm in the UI to submit it.`;
      }

      if (toolName === "search_policies") {
        if (!data.answer || data.answer === "I don't know.") {
          return "I don't know.";
        }
        const docIds = [...new Set((data.sources || []).map((s) => s.doc_id))];
        const cited = docIds.length ? ` (Source: ${docIds.join(", ")})` : "";
        return `${data.answer}${cited}`;
      }

      return JSON.stringify(data);
    });

    return parts.join(" ");
  }
}

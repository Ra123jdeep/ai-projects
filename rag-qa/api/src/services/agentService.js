import { AGENT_TOOLS } from "../providers/llmProvider.js";

export const MAX_AGENT_STEPS = 5;

const SYSTEM_PROMPT = `You are the Northwind HR Policy Assistant.
You help employees with HR policy questions, leave balance checks, and drafting expense claims.
Rules:
1. Always use search_policies to look up HR policy questions. Cite the doc_id in your answer.
2. If the policy text does not contain the answer, say "I don't know." Do not guess or make up policies.
3. Use get_leave_balance when an employee asks about their remaining leave days.
4. Use draft_expense_claim when an employee asks to file or submit an expense claim. Remind them that it is only a draft and they must click Confirm in the UI to submit it.`;

/**
 * Deduplicate sources by (doc_id, chunk_id) so the response stays clean.
 */
function mergeSources(existing, incoming) {
  const seen = new Set(existing.map((s) => `${s.doc_id}:${s.chunk_id}`));
  for (const src of incoming) {
    const key = `${src.doc_id}:${src.chunk_id}`;
    if (!seen.has(key)) {
      seen.add(key);
      existing.push(src);
    }
  }
}

/**
 * Runs the tool-calling agent loop (up to MAX_AGENT_STEPS = 5 iterations).
 */
export function createAgentService({ llmProvider, toolRunner }) {
  return {
    async chat({ employee_id, message, history = [] }) {
      const workingMessages = [
        ...history.map((item) => ({
          role: item.role,
          content: item.content
        })),
        {
          role: "user",
          content: `[Employee ID: ${employee_id}] ${message}`
        }
      ];

      const sources = [];
      const toolCallsMade = [];

      for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
        const response = await llmProvider.generate({
          system: SYSTEM_PROMPT,
          messages: workingMessages,
          tools: AGENT_TOOLS,
          context: { employee_id }
        });

        if (response.stopReason !== "tool_use" || !response.toolCalls?.length) {
          return {
            answer: response.text || "I don't know.",
            sources,
            tool_calls: toolCallsMade,
            offline: Boolean(llmProvider.isOffline)
          };
        }

        // Record the assistant's tool request in message history.
        workingMessages.push({
          role: "assistant",
          content: response.toolCalls.map((call) => ({
            type: "tool_use",
            id: call.id,
            name: call.name,
            input: call.input
          }))
        });

        // Execute each requested tool and collect results.
        const toolResultBlocks = [];
        for (const call of response.toolCalls) {
          let output;
          let isError = false;
          try {
            output = await toolRunner.runTool(call.name, call.input);
            if (call.name === "search_policies" && Array.isArray(output?.sources)) {
              mergeSources(sources, output.sources);
            }
          } catch (err) {
            isError = true;
            output = { error: err.message };
          }

          toolCallsMade.push({
            name: call.name,
            input: call.input,
            output
          });

          toolResultBlocks.push({
            type: "tool_result",
            tool_use_id: call.id,
            is_error: isError,
            content: JSON.stringify(output)
          });
        }

        workingMessages.push({
          role: "user",
          content: toolResultBlocks
        });
      }

      return {
        answer:
          "I reached the maximum number of steps while processing your request. Please try rephrasing your question.",
        sources,
        tool_calls: toolCallsMade,
        offline: Boolean(llmProvider.isOffline)
      };
    }
  };
}

import { Router } from "express";
import { buildRecording, buildStoreSummary } from "../replay/recording.js";

export const MAX_MESSAGE_LENGTH = 1000;

function validateChatBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "Request body must be a JSON object.";
  }

  const { message, history } = body;

  if (typeof message !== "string" || !message.trim()) {
    return "message must be a non-empty string.";
  }

  if (message.trim().length > MAX_MESSAGE_LENGTH) {
    return `message must be at most ${MAX_MESSAGE_LENGTH} characters.`;
  }

  if (history !== undefined) {
    if (!Array.isArray(history)) {
      return "history must be an array of { role, content } objects.";
    }
    for (const item of history) {
      if (
        !item ||
        typeof item !== "object" ||
        !["user", "assistant"].includes(item.role) ||
        typeof item.content !== "string"
      ) {
        return "Each history item must have role ('user' or 'assistant') and string content.";
      }
    }
  }

  return null;
}

export function createChatRouter({
  agentService,
  requireAuth,
  analyticsStore,
  claimService,
  leaveService,
  leaveRequestService
}) {
  const router = Router();

  router.post("/chat", requireAuth, async (req, res, next) => {
    const validationError = validateChatBody(req.body);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const shouldRecord = req.get("X-Record") === "1" && Boolean(req.user);
    const startedAt = Date.now();
    try {
      // employee_id comes ONLY from the verified auth token, never from req.body.
      const result = await agentService.chat({
        employee_id: req.user.employee_id,
        message: req.body.message.trim(),
        history: req.body.history || [],
        record: shouldRecord
      });

      const latencyMs = Math.max(0, Date.now() - startedAt);
      let eventId = null;
      if (analyticsStore) {
        const toolsUsed = [...new Set((result.tool_calls || []).map((t) => t.name))].join(",");
        const answeredIdk = (result.answer || "").trim().toLowerCase() === "i don't know.";
        eventId = await analyticsStore.recordEvent({
          employee_id: req.user.employee_id,
          tools_used: toolsUsed,
          answered_idk: answeredIdk,
          model_busy: Boolean(result.rate_limited),
          latency_ms: latencyMs
        });
      }

      const { _recordingData, ...publicResult } = result;
      if (shouldRecord && _recordingData) {
        const storeSummary = buildStoreSummary({
          claimService,
          leaveService,
          leaveRequestService
        });
        publicResult.recording = buildRecording({
          employee_id: req.user.employee_id,
          message: req.body.message.trim(),
          history: req.body.history || [],
          model_turns: _recordingData.model_turns,
          tool_results: _recordingData.tool_results,
          store_summary: storeSummary
        });
      }

      return res.json({ ...publicResult, event_id: eventId });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

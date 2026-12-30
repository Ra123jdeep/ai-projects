import { Router } from "express";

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

export function createChatRouter({ agentService, requireAuth }) {
  const router = Router();

  router.post("/chat", requireAuth, async (req, res, next) => {
    const validationError = validateChatBody(req.body);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    try {
      // employee_id comes ONLY from the verified auth token, never from req.body.
      const result = await agentService.chat({
        employee_id: req.user.employee_id,
        message: req.body.message.trim(),
        history: req.body.history || []
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

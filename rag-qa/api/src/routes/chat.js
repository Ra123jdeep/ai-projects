import { Router } from "express";

export const MAX_MESSAGE_LENGTH = 1000;

function validateChatBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "Request body must be a JSON object.";
  }

  const { employee_id, message, history } = body;

  if (typeof employee_id !== "string" || !employee_id.trim()) {
    return "employee_id must be a non-empty string.";
  }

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

export function createChatRouter({ agentService }) {
  const router = Router();

  router.post("/chat", async (req, res, next) => {
    const validationError = validateChatBody(req.body);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    try {
      const result = await agentService.chat({
        employee_id: req.body.employee_id.trim(),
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

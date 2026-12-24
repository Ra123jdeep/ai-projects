import cors from "cors";
import express from "express";
import { createIpRateLimiter } from "./middleware/rateLimit.js";
import { OfflineLlmProvider } from "./providers/offlineProvider.js";
import { createChatRouter } from "./routes/chat.js";
import { createClaimsRouter } from "./routes/claims.js";
import { createAgentService } from "./services/agentService.js";
import { createClaimService } from "./services/claimService.js";
import { createDailyCapTracker } from "./services/dailyCap.js";
import { createLeaveService } from "./services/leaveService.js";
import { createRagClient } from "./services/ragClient.js";
import { createToolRunner } from "./services/toolRunner.js";

export function createApp({
  llmProvider = new OfflineLlmProvider(),
  ragClient = createRagClient(),
  leaveService = createLeaveService(),
  claimService = createClaimService(),
  corsOrigin = process.env.WEB_ORIGIN || "http://localhost:5173",
  rateLimitMaxPerMin = Number(process.env.RATE_LIMIT_MAX_PER_MIN) || 60,
  dailyModelCallCap = Number(process.env.DAILY_MODEL_CALL_CAP) || 500
} = {}) {
  const app = express();
  app.use(
    cors({
      origin(requestOrigin, callback) {
        if (!requestOrigin || requestOrigin === corsOrigin) {
          return callback(null, true);
        }
        return callback(null, false);
      }
    })
  );
  app.use(express.json());

  const toolRunner = createToolRunner({ ragClient, leaveService, claimService });
  const dailyCap = createDailyCapTracker({ maxCallsPerDay: dailyModelCallCap });
  const agentService = createAgentService({ llmProvider, toolRunner, dailyCap });

  app.get("/health", async (req, res) => {
    const ragHealth = await ragClient.checkHealth();
    res.json({
      status: "ok",
      offline: Boolean(llmProvider.isOffline),
      provider: llmProvider.name,
      rag_service: ragHealth
    });
  });

  app.get("/employees", (req, res) => {
    res.json({ employees: leaveService.listEmployees() });
  });

  app.use("/chat", createIpRateLimiter({ maxRequests: rateLimitMaxPerMin }));
  app.use(createChatRouter({ agentService }));
  app.use(createClaimsRouter({ claimService }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.statusCode || 500;
    const safeMessage =
      status >= 500
        ? "The AI model could not complete this request. Please try again."
        : err.message || "Request failed.";
    res.status(status).json({ error: safeMessage });
  });

  return app;
}

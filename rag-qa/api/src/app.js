import cors from "cors";
import express from "express";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createIpRateLimiter } from "./middleware/rateLimit.js";
import { OfflineLlmProvider } from "./providers/offlineProvider.js";
import { createAdminRouter } from "./routes/admin.js";
import { createAuthRouter } from "./routes/auth.js";
import { createChatRouter } from "./routes/chat.js";
import { createClaimsRouter } from "./routes/claims.js";
import { createFeedbackRouter } from "./routes/feedback.js";
import { createLeaveRouter } from "./routes/leave.js";
import { createAgentService } from "./services/agentService.js";
import { createAnalyticsStore } from "./services/analyticsStore.js";
import { createAuthService, DEFAULT_SESSION_TTL_SECONDS } from "./services/authService.js";
import { createClaimService } from "./services/claimService.js";
import { createDailyCapTracker } from "./services/dailyCap.js";
import { createLeaveRequestService } from "./services/leaveRequestService.js";
import { createLeaveService } from "./services/leaveService.js";
import { createOrgService } from "./services/orgService.js";
import { createRagClient } from "./services/ragClient.js";
import { createToolRunner } from "./services/toolRunner.js";

export function createApp({
  llmProvider = new OfflineLlmProvider(),
  ragClient = createRagClient(),
  leaveService = createLeaveService(),
  claimService = createClaimService(),
  orgService = createOrgService(),
  leaveRequestService = createLeaveRequestService({ leaveService, orgService }),
  analyticsStore = createAnalyticsStore(),
  corsOrigin = process.env.WEB_ORIGIN || "http://localhost:5173",
  rateLimitMaxPerMin = Number(process.env.RATE_LIMIT_MAX_PER_MIN) || 60,
  loginRateLimitMaxPerMin = Number(process.env.LOGIN_RATE_LIMIT_MAX_PER_MIN) || 10,
  dailyModelCallCap = Number(process.env.DAILY_MODEL_CALL_CAP) || 500,
  authSecret = process.env.AUTH_SECRET,
  sessionTtlSeconds = DEFAULT_SESSION_TTL_SECONDS
} = {}) {
  const effectiveSecret =
    authSecret && authSecret.trim()
      ? authSecret.trim()
      : process.env.NODE_ENV === "test"
        ? "test-only-auth-secret"
        : "";

  if (!effectiveSecret) {
    throw new Error("AUTH_SECRET environment variable is required outside test mode.");
  }

  const app = express();
  app.use(
    cors({
      origin(requestOrigin, callback) {
        if (!requestOrigin || requestOrigin === corsOrigin) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true
    })
  );
  app.use(express.json());

  const authService = createAuthService({
    authSecret: effectiveSecret,
    ttlSeconds: sessionTtlSeconds
  });
  const { requireAuth, requireRole } = createAuthMiddleware({ authService });

  const toolRunner = createToolRunner({
    ragClient,
    leaveService,
    claimService,
    orgService,
    leaveRequestService
  });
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

  app.use(createAuthRouter({ authService, requireAuth, loginRateLimitMaxPerMin }));
  app.use(
    createAdminRouter({ requireAuth, requireRole, leaveService, claimService, analyticsStore })
  );

  app.get("/employees", requireAuth, requireRole("hr_admin"), (req, res) => {
    res.json({ employees: leaveService.listEmployees() });
  });

  app.use("/chat", requireAuth, createIpRateLimiter({ maxRequests: rateLimitMaxPerMin }));
  app.use(
    createChatRouter({
      agentService,
      requireAuth,
      analyticsStore,
      claimService,
      leaveService,
      leaveRequestService
    })
  );
  app.use(createClaimsRouter({ claimService, requireAuth }));
  app.use(createLeaveRouter({ leaveRequestService, requireAuth }));
  app.use(createFeedbackRouter({ analyticsStore, requireAuth }));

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

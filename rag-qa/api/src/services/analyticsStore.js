import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.resolve(__dirname, "../../data/analytics/events.db");

export class FeedbackError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    tools_used TEXT NOT NULL,
    answered_idk INTEGER NOT NULL,
    model_busy INTEGER NOT NULL,
    latency_ms INTEGER NOT NULL,
    rating INTEGER
  );
`;

let sqlPromise = null;
function getSql() {
  if (!sqlPromise) {
    sqlPromise = initSqlJs();
  }
  return sqlPromise;
}

/**
 * Small SQLite analytics & feedback store backed by sql.js (pure JS/WASM).
 * Stores only event metadata and numeric ratings — never message text, answers, or secrets.
 */
export function createAnalyticsStore({
  dbPath = process.env.ANALYTICS_DB_PATH ||
    (process.env.NODE_ENV === "test" ? ":memory:" : DEFAULT_DB_PATH)
} = {}) {
  const isMemory = dbPath === ":memory:";
  let dbInstance = null;

  const readyPromise = (async () => {
    const SQL = await getSql();
    if (!isMemory && fs.existsSync(dbPath)) {
      const fileBuffer = fs.readFileSync(dbPath);
      dbInstance = new SQL.Database(fileBuffer);
    } else {
      dbInstance = new SQL.Database();
    }
    dbInstance.run(CREATE_TABLE_SQL);
    return dbInstance;
  })();

  function persist() {
    if (isMemory || !dbInstance) return;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const data = dbInstance.export();
    fs.writeFileSync(dbPath, Buffer.from(data));
  }

  function queryAll(db, sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  }

  return {
    async recordEvent({
      employee_id,
      tools_used = "",
      answered_idk = false,
      model_busy = false,
      latency_ms = 0,
      timestamp = new Date().toISOString()
    }) {
      const db = await readyPromise;
      const id = `evt-${crypto.randomUUID().slice(0, 12)}`;
      db.run(
        `INSERT INTO events (id, timestamp, employee_id, tools_used, answered_idk, model_busy, latency_ms, rating)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          id,
          timestamp,
          String(employee_id),
          String(tools_used),
          answered_idk ? 1 : 0,
          model_busy ? 1 : 0,
          Math.max(0, Math.round(Number(latency_ms) || 0))
        ]
      );
      persist();
      return id;
    },

    async submitFeedback({ event_id, employee_id, rating }) {
      if (!event_id || typeof event_id !== "string" || !event_id.trim()) {
        throw new FeedbackError(400, "event_id is required.");
      }
      if (rating !== 1 && rating !== -1) {
        throw new FeedbackError(400, "rating must be 1 or -1.");
      }

      const db = await readyPromise;
      const rows = queryAll(db, "SELECT id, employee_id, rating FROM events WHERE id = ?", [
        event_id.trim()
      ]);
      if (rows.length === 0) {
        throw new FeedbackError(404, "Event not found.");
      }

      const event = rows[0];
      if (event.employee_id !== employee_id) {
        throw new FeedbackError(403, "You can only rate your own responses.");
      }
      if (event.rating !== null && event.rating !== undefined) {
        throw new FeedbackError(400, "Feedback has already been submitted for this response.");
      }

      db.run("UPDATE events SET rating = ? WHERE id = ?", [rating, event.id]);
      persist();
      return { ok: true, event_id: event.id, rating };
    },

    async getAnalytics({ now = new Date() } = {}) {
      const db = await readyPromise;
      const rows = queryAll(
        db,
        "SELECT timestamp, tools_used, answered_idk, model_busy, latency_ms, rating FROM events"
      );

      const total = rows.length;
      const questionsPerTool = {};
      let idkCount = 0;
      let busyCount = 0;
      let thumbsUp = 0;
      let thumbsDown = 0;
      const latencies = [];

      // Build last 14 days map (YYYY-MM-DD in UTC)
      const dayCounts = new Map();
      for (let offset = 13; offset >= 0; offset -= 1) {
        const d = new Date(now);
        d.setUTCDate(d.getUTCDate() - offset);
        dayCounts.set(d.toISOString().slice(0, 10), 0);
      }

      for (const row of rows) {
        const tools = String(row.tools_used || "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        if (tools.length === 0) {
          questionsPerTool.none = (questionsPerTool.none || 0) + 1;
        } else {
          for (const tool of new Set(tools)) {
            questionsPerTool[tool] = (questionsPerTool[tool] || 0) + 1;
          }
        }

        if (Number(row.answered_idk) === 1) idkCount += 1;
        if (Number(row.model_busy) === 1) busyCount += 1;
        if (Number(row.rating) === 1) thumbsUp += 1;
        if (Number(row.rating) === -1) thumbsDown += 1;

        latencies.push(Number(row.latency_ms) || 0);

        const dayKey = String(row.timestamp || "").slice(0, 10);
        if (dayCounts.has(dayKey)) {
          dayCounts.set(dayKey, dayCounts.get(dayKey) + 1);
        }
      }

      latencies.sort((a, b) => a - b);
      const avgLatency =
        total === 0 ? null : Math.round(latencies.reduce((sum, v) => sum + v, 0) / total);
      const p95Latency =
        total === 0 ? null : latencies[Math.max(0, Math.ceil(0.95 * total) - 1)];

      const perDay = Array.from(dayCounts.entries()).map(([date, count]) => ({ date, count }));

      return {
        total_questions: total,
        questions_per_tool: questionsPerTool,
        idk_count: idkCount,
        idk_rate: total < 5 ? null : Number((idkCount / total).toFixed(4)),
        model_busy_count: busyCount,
        model_busy_rate: total < 5 ? null : Number((busyCount / total).toFixed(4)),
        thumbs_up: thumbsUp,
        thumbs_down: thumbsDown,
        avg_latency_ms: avgLatency,
        p95_latency_ms: p95Latency,
        per_day: perDay
      };
    },

    async listRawEventsForTest() {
      const db = await readyPromise;
      return queryAll(db, "SELECT * FROM events");
    }
  };
}

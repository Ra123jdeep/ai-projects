/**
 * Tracks daily LLM provider calls in memory and enforces a configurable daily cap.
 */
export class DailyCapError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 429;
  }
}

export function createDailyCapTracker({
  maxCallsPerDay = Number(process.env.DAILY_MODEL_CALL_CAP) || 500
} = {}) {
  let currentDay = new Date().toISOString().slice(0, 10);
  let count = 0;

  return {
    consume() {
      const today = new Date().toISOString().slice(0, 10);
      if (today !== currentDay) {
        currentDay = today;
        count = 0;
      }
      if (count >= maxCallsPerDay) {
        throw new DailyCapError(
          `Daily model call cap (${maxCallsPerDay}) reached. Please try again tomorrow.`
        );
      }
      count += 1;
    },
    getCount() {
      return count;
    }
  };
}

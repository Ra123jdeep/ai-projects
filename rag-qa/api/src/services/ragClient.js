/**
 * HTTP client for the Python rag-service (FastAPI).
 * Uses Node 20's built-in fetch API.
 */
export function createRagClient({
  baseUrl = process.env.RAG_SERVICE_URL || "http://127.0.0.1:8000",
  fetchImpl = fetch
} = {}) {
  const cleanBaseUrl = baseUrl.replace(/\/+$/, "");

  return {
    async searchPolicies(query) {
      if (!query || typeof query !== "string" || !query.trim()) {
        throw new Error("query must be a non-empty string");
      }

      const response = await fetchImpl(`${cleanBaseUrl}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: query.trim() })
      });

      if (!response.ok) {
        throw new Error(`rag-service returned HTTP ${response.status}`);
      }

      const data = await response.json();
      const sources = Array.isArray(data.sources)
        ? data.sources.map((s) => ({
            doc_id: s.doc_id,
            chunk_id: s.chunk_id,
            score: s.score,
            text: s.text
          }))
        : [];

      return {
        answer: data.answer || "I don't know.",
        sources
      };
    },

    async checkHealth() {
      try {
        const response = await fetchImpl(`${cleanBaseUrl}/health`);
        if (!response.ok) {
          return { ok: false, status: response.status };
        }
        const data = await response.json();
        return { ok: true, ...data };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
  };
}

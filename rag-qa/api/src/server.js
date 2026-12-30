import { createApp } from "./app.js";
import { createLlmProvider } from "./providers/index.js";

if (!process.env.AUTH_SECRET || !process.env.AUTH_SECRET.trim()) {
  console.error("FATAL: AUTH_SECRET environment variable must be set before starting the server.");
  process.exit(1);
}

const PORT = Number(process.env.PORT) || 3001;
const llmProvider = createLlmProvider();
const app = createApp({ llmProvider });

app.listen(PORT, () => {
  // Never log ANTHROPIC_API_KEY, GEMINI_API_KEY, or AUTH_SECRET.
  console.log(
    `HR Policy Assistant API listening on http://localhost:${PORT} (provider=${llmProvider.name}, offline=${llmProvider.isOffline})`
  );
});

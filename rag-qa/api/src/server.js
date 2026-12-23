import { createApp } from "./app.js";
import { createLlmProvider } from "./providers/index.js";

const PORT = Number(process.env.PORT) || 3001;
const llmProvider = createLlmProvider();
const app = createApp({ llmProvider });

app.listen(PORT, () => {
  // Never log ANTHROPIC_API_KEY; only log provider name and offline status.
  console.log(
    `HR Policy Assistant API listening on http://localhost:${PORT} (provider=${llmProvider.name}, offline=${llmProvider.isOffline})`
  );
});

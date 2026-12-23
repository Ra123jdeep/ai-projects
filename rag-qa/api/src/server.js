import { createApp } from "./app.js";
import { OfflineLlmProvider } from "./providers/offlineProvider.js";

const PORT = Number(process.env.PORT) || 3001;
const llmProvider = new OfflineLlmProvider();
const app = createApp({ llmProvider });

app.listen(PORT, () => {
  console.log(`HR Policy Assistant API listening on http://localhost:${PORT} (offline=${llmProvider.isOffline})`);
});

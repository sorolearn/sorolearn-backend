import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";

// Load .env for local development. In production the host sets real env vars
// and there's no .env file, which is fine.
try {
  process.loadEnvFile();
} catch {
  // no .env file
}

const { port, ...options } = readConfig(process.env);

serve({ fetch: createApp(options).fetch, port }, (info) => {
  console.log(`sorolearn-backend listening on http://localhost:${info.port}`);
});

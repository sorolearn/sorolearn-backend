import { DEFAULT_MINT_RATE_LIMITS, type AppOptions } from "./app.js";

export interface Config extends Required<AppOptions> {
  port: number;
}

type Env = Record<string, string | undefined>;

/** A whole number >= min, or the fallback when unset. Anything else is a startup error. */
function intFromEnv(env: Env, name: string, fallback: number, min: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be a whole number >= ${min}, got "${raw}"`);
  }
  return value;
}

/**
 * Server settings from environment variables (see .env.example). Throws on an
 * invalid value, so a typo stops the server at startup instead of silently
 * turning a limit off.
 */
export function readConfig(env: Env): Config {
  const { perClient, global } = DEFAULT_MINT_RATE_LIMITS;
  return {
    port: intFromEnv(env, "PORT", 4000, 1),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? "http://localhost:3000")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    trustProxyHops: intFromEnv(env, "TRUST_PROXY_HOPS", 0, 0),
    mintRateLimits: {
      perClient: {
        max: intFromEnv(env, "MINT_RATE_LIMIT_PER_CLIENT", perClient.max, 1),
        windowMs: perClient.windowMs,
      },
      global: {
        max: intFromEnv(env, "MINT_RATE_LIMIT_GLOBAL", global.max, 1),
        windowMs: global.windowMs,
      },
    },
  };
}

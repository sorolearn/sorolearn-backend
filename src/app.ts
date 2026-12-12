import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { StrKey } from "@stellar/stellar-sdk";
import { isKnownCourse } from "./courses.js";
import {
  ContractAlreadyMintedError,
  hasCertificateOnChain,
  mintCertificateOnChain,
} from "./certificate-contract.js";
import { clientIp, createFixedWindowLimiter, type WindowLimit } from "./rate-limit.js";

const HOUR_MS = 60 * 60 * 1000;

export interface MintRateLimits {
  /** Mint requests allowed per client IP. */
  perClient: WindowLimit;
  /**
   * Mint attempts allowed across all clients. Only requests that pass
   * validation count, so junk traffic can't use up everyone's allowance.
   * This bounds what the admin account spends on fees even if the per-client
   * limit is dodged by rotating IPs.
   */
  global: WindowLimit;
}

export const DEFAULT_MINT_RATE_LIMITS: MintRateLimits = {
  // A learner mints at most one certificate per course (3 today).
  perClient: { max: 5, windowMs: HOUR_MS },
  global: { max: 100, windowMs: HOUR_MS },
};

export interface AppOptions {
  /** Origins allowed to call the API from a browser (the frontend's URL). */
  allowedOrigins: string[];
  mintRateLimits?: MintRateLimits;
  /**
   * Reverse proxies in front of this server (0 when it's exposed directly).
   * Decides which X-Forwarded-For entry is the client's IP; see clientIp().
   */
  trustProxyHops?: number;
}

function isValidLearner(learner: unknown): learner is string {
  return typeof learner === "string" && StrKey.isValidEd25519PublicKey(learner);
}

function tooManyRequests(c: Context, retryAfterSeconds: number) {
  c.header("Retry-After", String(retryAfterSeconds));
  return c.json({ error: "Too many mint requests. Try again later." }, 429);
}

export function createApp({
  allowedOrigins,
  mintRateLimits = DEFAULT_MINT_RATE_LIMITS,
  trustProxyHops = 0,
}: AppOptions) {
  const app = new Hono();
  const perClientMints = createFixedWindowLimiter(mintRateLimits.perClient);
  const globalMints = createFixedWindowLimiter(mintRateLimits.global);

  // Registered first so that every response, 429s included, carries CORS
  // headers and the frontend can read the error.
  app.use("/api/*", cors({ origin: allowedOrigins, allowMethods: ["GET", "POST"] }));

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/api/certificate/mint", async (c) => {
    const perClient = perClientMints.hit(clientIp(c, trustProxyHops));
    if (!perClient.allowed) return tooManyRequests(c, perClient.retryAfterSeconds);

    // Untrusted input: anything JSON can be (or not JSON at all).
    const body: unknown = await c.req.json().catch(() => null);
    const { learner, course } = (typeof body === "object" && body !== null ? body : {}) as {
      learner?: unknown;
      course?: unknown;
    };

    if (!isValidLearner(learner)) {
      return c.json({ error: "Invalid learner address" }, 400);
    }
    if (!isKnownCourse(course)) {
      return c.json({ error: "Invalid course" }, 400);
    }

    const global = globalMints.hit("all");
    if (!global.allowed) return tooManyRequests(c, global.retryAfterSeconds);

    try {
      const txHash = await mintCertificateOnChain(learner, course);
      return c.json({ txHash });
    } catch (err) {
      if (err instanceof ContractAlreadyMintedError) {
        return c.json({ error: err.message }, 409);
      }
      console.error("mint_certificate failed", err);
      return c.json({ error: "Mint failed" }, 500);
    }
  });

  app.get("/api/certificate/status", async (c) => {
    const learner = c.req.query("learner");
    const course = c.req.query("course");

    if (!isValidLearner(learner)) {
      return c.json({ error: "Invalid learner address" }, 400);
    }
    if (!isKnownCourse(course)) {
      return c.json({ error: "Invalid course" }, 400);
    }

    try {
      const hasCertificate = await hasCertificateOnChain(learner, course);
      return c.json({ hasCertificate });
    } catch (err) {
      console.error("has_certificate failed", err);
      return c.json({ error: "Status check failed" }, 500);
    }
  });

  return app;
}

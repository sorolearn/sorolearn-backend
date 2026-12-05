import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";

export interface WindowLimit {
  /** Requests allowed per window. */
  max: number;
  windowMs: number;
}

export type HitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Fixed-window counter per key, held in memory. Counts are per process: with
 * several instances behind a load balancer, each enforces its own limit.
 */
export function createFixedWindowLimiter({ max, windowMs }: WindowLimit) {
  const windows = new Map<string, { start: number; count: number }>();
  let lastSweep = 0;

  return {
    hit(key: string, now = Date.now()): HitResult {
      // Drop expired windows at most once per window, so a flood of distinct
      // keys (e.g. rotating IPs) can't grow the map without bound.
      if (now - lastSweep >= windowMs) {
        for (const [k, w] of windows) if (now - w.start >= windowMs) windows.delete(k);
        lastSweep = now;
      }

      let w = windows.get(key);
      if (!w || now - w.start >= windowMs) {
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      if (w.count >= max) {
        return { allowed: false, retryAfterSeconds: Math.ceil((w.start + windowMs - now) / 1000) };
      }
      w.count++;
      return { allowed: true };
    },

    /** Number of keys currently tracked (for tests). */
    get size() {
      return windows.size;
    },
  };
}

/**
 * The client's IP address. Behind `trustProxyHops` reverse proxies, each proxy
 * appends the address it received the request from to X-Forwarded-For, so the
 * client is the entry that many places from the right. Entries further left
 * were supplied by the client and can't be trusted. With 0 hops (direct
 * exposure), X-Forwarded-For is ignored and the socket address is used.
 */
export function clientIp(c: Context, trustProxyHops: number): string {
  if (trustProxyHops > 0) {
    const forwarded = c.req.header("x-forwarded-for");
    if (forwarded) {
      const hops = forwarded
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      const ip = hops[hops.length - trustProxyHops];
      if (ip) return ip;
    }
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // No Node socket, e.g. app.request() in tests.
    return "unknown";
  }
}

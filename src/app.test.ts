import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

vi.mock("./certificate-contract.js", () => {
  class ContractAlreadyMintedError extends Error {}
  return {
    ContractAlreadyMintedError,
    mintCertificateOnChain: vi.fn(),
    hasCertificateOnChain: vi.fn(),
  };
});

import { createApp } from "./app.js";
import {
  ContractAlreadyMintedError,
  hasCertificateOnChain,
  mintCertificateOnChain,
} from "./certificate-contract.js";

const FRONTEND = "http://localhost:3000";
const HOUR_MS = 60 * 60 * 1000;
// Limits high enough that the route tests below never trip them; rate
// limiting has its own tests at the end of this file.
const app = createApp({
  allowedOrigins: [FRONTEND],
  mintRateLimits: {
    perClient: { max: 1000, windowMs: HOUR_MS },
    global: { max: 1000, windowMs: HOUR_MS },
  },
});
const learner = Keypair.random().publicKey();

function mint(body: unknown, target = app, headers: Record<string, string> = {}) {
  return target.request("/api/certificate/mint", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function status(params: Record<string, string>) {
  return app.request(`/api/certificate/status?${new URLSearchParams(params)}`);
}

beforeEach(() => {
  vi.mocked(mintCertificateOnChain).mockReset();
  vi.mocked(hasCertificateOnChain).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /health", () => {
  it("responds ok", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("POST /api/certificate/mint", () => {
  it("mints and returns the transaction hash", async () => {
    vi.mocked(mintCertificateOnChain).mockResolvedValue("abc123");

    const res = await mint({ learner, course: "beginner" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ txHash: "abc123" });
    expect(mintCertificateOnChain).toHaveBeenCalledWith(learner, "beginner");
  });

  it("rejects an invalid learner address", async () => {
    const res = await mint({ learner: "not-an-address", course: "beginner" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid learner address" });
    expect(mintCertificateOnChain).not.toHaveBeenCalled();
  });

  it("rejects an unknown course", async () => {
    const res = await mint({ learner, course: "underwater-basket-weaving" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid course" });
    expect(mintCertificateOnChain).not.toHaveBeenCalled();
  });

  it("rejects a body that isn't JSON", async () => {
    const res = await mint("{not json");
    expect(res.status).toBe(400);
  });

  it.each(["null", "[]", "42", '"beginner"', "true"])("rejects the JSON body %s with 400, not a crash", async (raw) => {
    const res = await mint(raw);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid learner address" });
    expect(mintCertificateOnChain).not.toHaveBeenCalled();
  });

  it("returns 409 when the certificate was already minted", async () => {
    vi.mocked(mintCertificateOnChain).mockRejectedValue(
      new ContractAlreadyMintedError("Certificate already minted")
    );

    const res = await mint({ learner, course: "beginner" });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Certificate already minted" });
  });

  it("returns 500 without leaking the underlying error", async () => {
    vi.mocked(mintCertificateOnChain).mockRejectedValue(new Error("RPC exploded: secret detail"));

    const res = await mint({ learner, course: "beginner" });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Mint failed" });
  });
});

describe("GET /api/certificate/status", () => {
  it("reports whether the learner holds a certificate", async () => {
    vi.mocked(hasCertificateOnChain).mockResolvedValue(true);

    const res = await status({ learner, course: "intermediate" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hasCertificate: true });
    expect(hasCertificateOnChain).toHaveBeenCalledWith(learner, "intermediate");
  });

  it("rejects a missing learner", async () => {
    const res = await status({ course: "beginner" });
    expect(res.status).toBe(400);
    expect(hasCertificateOnChain).not.toHaveBeenCalled();
  });

  it("rejects an unknown course", async () => {
    const res = await status({ learner, course: "nope" });
    expect(res.status).toBe(400);
  });

  it("returns 500 when the contract call fails", async () => {
    vi.mocked(hasCertificateOnChain).mockRejectedValue(new Error("boom"));

    const res = await status({ learner, course: "beginner" });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Status check failed" });
  });
});

describe("CORS", () => {
  it("allows the configured frontend origin", async () => {
    const res = await app.request("/api/certificate/status", {
      method: "OPTIONS",
      headers: { Origin: FRONTEND, "Access-Control-Request-Method": "GET" },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(FRONTEND);
  });

  it("does not allow other origins", async () => {
    const res = await app.request("/api/certificate/status", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});

describe("mint rate limiting", () => {
  function limitedApp(perClient: number, global: number, trustProxyHops = 1) {
    return createApp({
      allowedOrigins: [FRONTEND],
      trustProxyHops,
      mintRateLimits: {
        perClient: { max: perClient, windowMs: HOUR_MS },
        global: { max: global, windowMs: HOUR_MS },
      },
    });
  }
  const from = (ip: string) => ({ "X-Forwarded-For": ip, Origin: FRONTEND });

  beforeEach(() => {
    vi.mocked(mintCertificateOnChain).mockResolvedValue("tx");
  });

  it("returns 429 with Retry-After once a client passes its limit", async () => {
    const limited = limitedApp(2, 100);

    expect((await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"))).status).toBe(200);
    expect((await mint({ learner, course: "intermediate" }, limited, from("1.1.1.1"))).status).toBe(200);
    const res = await mint({ learner, course: "advanced" }, limited, from("1.1.1.1"));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "Too many mint requests. Try again later." });
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(mintCertificateOnChain).toHaveBeenCalledTimes(2);
  });

  it("keeps CORS headers on 429s so the frontend can read the error", async () => {
    const limited = limitedApp(1, 100);
    await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"));

    const res = await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"));

    expect(res.status).toBe(429);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(FRONTEND);
  });

  it("limits each client separately", async () => {
    const limited = limitedApp(1, 100);

    expect((await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"))).status).toBe(200);
    expect((await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"))).status).toBe(429);
    expect((await mint({ learner, course: "beginner" }, limited, from("2.2.2.2"))).status).toBe(200);
  });

  it("counts invalid requests against the client, but not the global cap", async () => {
    const limited = limitedApp(2, 1);

    // Junk from one client uses up that client's allowance...
    expect((await mint({ learner: "nope", course: "beginner" }, limited, from("6.6.6.6"))).status).toBe(400);
    expect((await mint({ learner: "nope", course: "beginner" }, limited, from("6.6.6.6"))).status).toBe(400);
    expect((await mint({ learner: "nope", course: "beginner" }, limited, from("6.6.6.6"))).status).toBe(429);
    // ...but leaves the global cap for real mint attempts.
    expect((await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"))).status).toBe(200);
  });

  it("caps mint attempts across all clients", async () => {
    const limited = limitedApp(100, 2);

    expect((await mint({ learner, course: "beginner" }, limited, from("1.1.1.1"))).status).toBe(200);
    expect((await mint({ learner, course: "beginner" }, limited, from("2.2.2.2"))).status).toBe(200);
    expect((await mint({ learner, course: "beginner" }, limited, from("3.3.3.3"))).status).toBe(429);
    expect(mintCertificateOnChain).toHaveBeenCalledTimes(2);
  });

  it("ignores X-Forwarded-For unless proxies are trusted", async () => {
    const direct = limitedApp(1, 100, 0);

    expect((await mint({ learner, course: "beginner" }, direct, from("1.1.1.1"))).status).toBe(200);
    // A different spoofed header doesn't make this a new client.
    expect((await mint({ learner, course: "beginner" }, direct, from("2.2.2.2"))).status).toBe(429);
  });

  it("does not rate-limit status checks", async () => {
    vi.mocked(hasCertificateOnChain).mockResolvedValue(false);
    const limited = limitedApp(1, 1);

    for (let i = 0; i < 5; i++) {
      const res = await limited.request(
        `/api/certificate/status?${new URLSearchParams({ learner, course: "beginner" })}`,
        { headers: from("1.1.1.1") }
      );
      expect(res.status).toBe(200);
    }
  });
});

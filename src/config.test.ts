import { describe, expect, it } from "vitest";
import { readConfig } from "./config.js";
import { DEFAULT_MINT_RATE_LIMITS } from "./app.js";

describe("readConfig", () => {
  it("uses safe defaults when nothing is set", () => {
    expect(readConfig({})).toEqual({
      port: 4000,
      allowedOrigins: ["http://localhost:3000"],
      trustProxyHops: 0,
      mintRateLimits: DEFAULT_MINT_RATE_LIMITS,
    });
  });

  it("reads every setting from env", () => {
    const config = readConfig({
      PORT: "8080",
      ALLOWED_ORIGINS: "https://sorolearn.vercel.app, https://preview.example.com ,",
      TRUST_PROXY_HOPS: "1",
      MINT_RATE_LIMIT_PER_CLIENT: "3",
      MINT_RATE_LIMIT_GLOBAL: "50",
    });

    expect(config.port).toBe(8080);
    expect(config.allowedOrigins).toEqual([
      "https://sorolearn.vercel.app",
      "https://preview.example.com",
    ]);
    expect(config.trustProxyHops).toBe(1);
    expect(config.mintRateLimits.perClient.max).toBe(3);
    expect(config.mintRateLimits.global.max).toBe(50);
  });

  it("treats empty values as unset", () => {
    expect(readConfig({ MINT_RATE_LIMIT_GLOBAL: " ", TRUST_PROXY_HOPS: "" })).toMatchObject({
      trustProxyHops: 0,
      mintRateLimits: { global: { max: DEFAULT_MINT_RATE_LIMITS.global.max } },
    });
  });

  it.each([
    ["MINT_RATE_LIMIT_PER_CLIENT", "0"],
    ["MINT_RATE_LIMIT_GLOBAL", "-5"],
    ["MINT_RATE_LIMIT_GLOBAL", "lots"],
    ["TRUST_PROXY_HOPS", "1.5"],
    ["PORT", "0"],
  ])("refuses to start with %s=%s", (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });
});

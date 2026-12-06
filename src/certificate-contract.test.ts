import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

// Stand-in for the generated contract client, so these tests exercise
// certificate-contract.ts's own logic (config, error mapping, caching)
// without touching the network.
const client = vi.hoisted(() => ({
  construct: vi.fn(),
  mint_certificate: vi.fn(),
  has_certificate: vi.fn(),
}));

vi.mock("./certificate-client.js", () => ({
  networks: {
    testnet: {
      networkPassphrase: "Test SDF Network ; September 2015",
      contractId: "CDEFAULTTESTNETCONTRACT",
    },
  },
  Client: class {
    mint_certificate = client.mint_certificate;
    has_certificate = client.has_certificate;
    constructor(options: unknown) {
      client.construct(options);
    }
  },
}));

type Module = typeof import("./certificate-contract.js");

const admin = Keypair.random();
const learner = Keypair.random().publicKey();

// certificate-contract.ts caches its client in module state, so each test
// gets a fresh copy of the module.
async function load(): Promise<Module> {
  vi.resetModules();
  return import("./certificate-contract.js");
}

/** What AssembledTransaction.signAndSend() resolves to, reduced to what we read. */
function sent(opts: { err?: string; txHash?: string; hash?: string }) {
  return {
    result: opts.err
      ? { isErr: () => true, unwrapErr: () => ({ message: opts.err }) }
      : { isErr: () => false },
    getTransactionResponse: opts.txHash ? { txHash: opts.txHash } : undefined,
    sendTransactionResponse: opts.hash ? { hash: opts.hash } : undefined,
  };
}

function mintResolvesTo(result: ReturnType<typeof sent>) {
  client.mint_certificate.mockResolvedValue({ signAndSend: vi.fn().mockResolvedValue(result) });
}

beforeEach(() => {
  client.construct.mockReset();
  client.mint_certificate.mockReset();
  client.has_certificate.mockReset();
  vi.stubEnv("CERTIFICATE_ADMIN_SECRET", admin.secret());
  vi.stubEnv("CERTIFICATE_CONTRACT_ID", undefined);
  vi.stubEnv("SOROBAN_RPC_URL", undefined);
  vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("client configuration", () => {
  it("refuses to mint without CERTIFICATE_ADMIN_SECRET", async () => {
    vi.stubEnv("CERTIFICATE_ADMIN_SECRET", "");
    const { mintCertificateOnChain } = await load();

    await expect(mintCertificateOnChain(learner, "beginner")).rejects.toThrow(
      "CERTIFICATE_ADMIN_SECRET is not configured"
    );
    expect(client.construct).not.toHaveBeenCalled();
  });

  it("checks status without CERTIFICATE_ADMIN_SECRET, using a client with no account or signer", async () => {
    vi.stubEnv("CERTIFICATE_ADMIN_SECRET", "");
    client.has_certificate.mockResolvedValue({ result: true });
    const { hasCertificateOnChain } = await load();

    await expect(hasCertificateOnChain(learner, "beginner")).resolves.toBe(true);

    expect(client.construct).toHaveBeenCalledTimes(1);
    expect(client.construct).toHaveBeenCalledWith({
      contractId: "CDEFAULTTESTNETCONTRACT",
      networkPassphrase: "Test SDF Network ; September 2015",
      rpcUrl: "https://soroban-testnet.stellar.org",
    });
  });

  it("mints against the testnet deployment by default, signing as the admin", async () => {
    mintResolvesTo(sent({ txHash: "abc" }));
    const { mintCertificateOnChain } = await load();

    await mintCertificateOnChain(learner, "beginner");

    expect(client.construct).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: "CDEFAULTTESTNETCONTRACT",
        networkPassphrase: "Test SDF Network ; September 2015",
        rpcUrl: "https://soroban-testnet.stellar.org",
        publicKey: admin.publicKey(),
        signTransaction: expect.any(Function),
        signAuthEntry: expect.any(Function),
      })
    );
  });

  it("uses the contract, RPC and network from env when set", async () => {
    vi.stubEnv("CERTIFICATE_CONTRACT_ID", "CCUSTOMCONTRACT");
    vi.stubEnv("SOROBAN_RPC_URL", "https://rpc.example.com");
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", "Public Global Stellar Network ; September 2015");
    client.has_certificate.mockResolvedValue({ result: false });
    mintResolvesTo(sent({ txHash: "abc" }));
    const { hasCertificateOnChain, mintCertificateOnChain } = await load();

    await hasCertificateOnChain(learner, "beginner");
    await mintCertificateOnChain(learner, "beginner");

    const expected = expect.objectContaining({
      contractId: "CCUSTOMCONTRACT",
      rpcUrl: "https://rpc.example.com",
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });
    expect(client.construct).toHaveBeenCalledTimes(2);
    expect(client.construct).toHaveBeenNthCalledWith(1, expected);
    expect(client.construct).toHaveBeenNthCalledWith(2, expected);
  });

  it("builds each client once and reuses it", async () => {
    client.has_certificate.mockResolvedValue({ result: true });
    mintResolvesTo(sent({ txHash: "abc" }));
    const { hasCertificateOnChain, mintCertificateOnChain } = await load();

    await hasCertificateOnChain(learner, "beginner");
    await hasCertificateOnChain(learner, "advanced");
    await mintCertificateOnChain(learner, "beginner");
    await mintCertificateOnChain(learner, "advanced");

    // One read-only client and one admin client.
    expect(client.construct).toHaveBeenCalledTimes(2);
  });
});

describe("mintCertificateOnChain", () => {
  it("mints for the learner and course and returns the confirmed tx hash", async () => {
    mintResolvesTo(sent({ txHash: "confirmed-hash", hash: "submitted-hash" }));
    const { mintCertificateOnChain } = await load();

    await expect(mintCertificateOnChain(learner, "beginner")).resolves.toBe("confirmed-hash");
    expect(client.mint_certificate).toHaveBeenCalledWith(
      { learner, course: "beginner" },
      expect.anything()
    );
  });

  it("gives the transaction 30 seconds rather than the SDK's 5 minutes", async () => {
    mintResolvesTo(sent({ txHash: "abc" }));
    const { mintCertificateOnChain, MINT_TIMEOUT_SECONDS } = await load();

    await mintCertificateOnChain(learner, "beginner");

    expect(MINT_TIMEOUT_SECONDS).toBe(30);
    expect(client.mint_certificate).toHaveBeenCalledWith(expect.anything(), {
      timeoutInSeconds: 30,
    });
  });

  it("falls back to the submitted hash when there is no confirmed response", async () => {
    mintResolvesTo(sent({ hash: "submitted-hash" }));
    const { mintCertificateOnChain } = await load();

    await expect(mintCertificateOnChain(learner, "beginner")).resolves.toBe("submitted-hash");
  });

  it("fails rather than report success with an empty hash", async () => {
    mintResolvesTo(sent({}));
    const { mintCertificateOnChain } = await load();

    await expect(mintCertificateOnChain(learner, "beginner")).rejects.toThrow(
      "Mint confirmed without a transaction hash"
    );
  });

  it("maps an AlreadyMinted result after submission to ContractAlreadyMintedError", async () => {
    mintResolvesTo(sent({ err: "AlreadyMinted" }));
    const { mintCertificateOnChain, ContractAlreadyMintedError } = await load();

    await expect(mintCertificateOnChain(learner, "beginner")).rejects.toBeInstanceOf(
      ContractAlreadyMintedError
    );
  });

  // With @stellar/stellar-sdk 17, building the transaction succeeds even when
  // simulation hit a contract error; signAndSend() then throws a
  // SimulationFailedError worded like this (observed against testnet).
  function simulationFails(contractError: number) {
    const err = new Error(
      `Transaction simulation failed: "HostError: Error(Contract, #${contractError})\n\nEvent log (newest first): ..."`
    );
    err.name = "SimulationFailedError";
    client.mint_certificate.mockResolvedValue({ signAndSend: vi.fn().mockRejectedValue(err) });
    return err;
  }

  it("maps a contract error #3 during simulation to ContractAlreadyMintedError", async () => {
    simulationFails(3);
    const { mintCertificateOnChain, ContractAlreadyMintedError } = await load();

    const err = await mintCertificateOnChain(learner, "beginner").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ContractAlreadyMintedError);
    expect((err as Error).message).toBe(`Certificate already minted for ${learner}/beginner`);
  });

  it("does not mistake other contract errors (e.g. #30) for AlreadyMinted", async () => {
    const original = simulationFails(30);
    const { mintCertificateOnChain, ContractAlreadyMintedError } = await load();

    const err = await mintCertificateOnChain(learner, "beginner").catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(ContractAlreadyMintedError);
    expect(err).toBe(original);
  });

  it("surfaces other post-submission contract errors by name", async () => {
    mintResolvesTo(sent({ err: "NotInitialized" }));
    const { mintCertificateOnChain, ContractAlreadyMintedError } = await load();

    const err = await mintCertificateOnChain(learner, "beginner").catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(ContractAlreadyMintedError);
    expect((err as Error).message).toBe("NotInitialized");
  });

  it("passes network failures through unchanged", async () => {
    const network = new Error("fetch failed");
    client.mint_certificate.mockResolvedValue({ signAndSend: vi.fn().mockRejectedValue(network) });
    const { mintCertificateOnChain } = await load();

    await expect(mintCertificateOnChain(learner, "beginner")).rejects.toBe(network);
  });
});

describe("hasCertificateOnChain", () => {
  it.each([true, false])("returns the contract's answer (%s)", async (answer) => {
    client.has_certificate.mockResolvedValue({ result: answer });
    const { hasCertificateOnChain } = await load();

    await expect(hasCertificateOnChain(learner, "intermediate")).resolves.toBe(answer);
    expect(client.has_certificate).toHaveBeenCalledWith({ learner, course: "intermediate" });
  });
});

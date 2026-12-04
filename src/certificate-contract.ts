import { Keypair } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import { Client, networks } from "./certificate-client.js";

// Talks to the certificate contract. Minting signs with the platform's admin
// key, which is the reason the backend exists: CERTIFICATE_ADMIN_SECRET must
// never reach the frontend. Reads need no key at all.

export class ContractAlreadyMintedError extends Error {}

let adminClient: Client | null = null;
let readClient: Client | null = null;

// Env is read lazily (on first use, not at import time) so that index.ts can
// load .env before anything here looks at process.env.
function networkConfig() {
  return {
    contractId: process.env.CERTIFICATE_CONTRACT_ID ?? networks.testnet.contractId,
    networkPassphrase:
      process.env.STELLAR_NETWORK_PASSPHRASE ?? networks.testnet.networkPassphrase,
    rpcUrl: process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org",
  };
}

/** Signs as the admin. Only needed for writes (minting). */
function getAdminClient(): Client {
  const adminSecret = process.env.CERTIFICATE_ADMIN_SECRET ?? "";
  if (!adminSecret) throw new Error("CERTIFICATE_ADMIN_SECRET is not configured");

  if (!adminClient) {
    const config = networkConfig();
    const admin = Keypair.fromSecret(adminSecret);
    const signer = basicNodeSigner(admin, config.networkPassphrase);
    adminClient = new Client({
      ...config,
      publicKey: admin.publicKey(),
      signTransaction: signer.signTransaction,
      signAuthEntry: signer.signAuthEntry,
    });
  }
  return adminClient;
}

/**
 * No account and no signer: read-only calls are answered by simulation, so
 * status checks keep working on a deployment without the admin secret.
 */
function getReadClient(): Client {
  if (!readClient) readClient = new Client(networkConfig());
  return readClient;
}

/**
 * Mints a completion certificate for `learner`/`course`, signed by the
 * platform admin. Returns the submitted transaction hash.
 */
// AlreadyMinted is Error variant #3 in the contract (see src/lib.rs in the sorolearn-contract repo).
// A contract error during simulation does not reach the Result checked below.
// Building the transaction succeeds, and signAndSend() then throws a
// SimulationFailedError, before signing, whose message contains
// `HostError: Error(Contract, #3)`. (Checked against testnet with
// @stellar/stellar-sdk 17.5.) The Result wrapper only carries errors returned
// after submission.
const ALREADY_MINTED_PATTERN = /Error\(Contract, #3\)|AlreadyMinted/;

export async function mintCertificateOnChain(learner: string, course: string): Promise<string> {
  try {
    const tx = await getAdminClient().mint_certificate({ learner, course });
    const sent = await tx.signAndSend();

    if (sent.result.isErr()) {
      const { message } = sent.result.unwrapErr();
      if (message === "AlreadyMinted") {
        throw new ContractAlreadyMintedError(`Certificate already minted for ${learner}/${course}`);
      }
      throw new Error(message);
    }

    return sent.getTransactionResponse?.txHash ?? sent.sendTransactionResponse?.hash ?? "";
  } catch (err) {
    if (err instanceof Error && ALREADY_MINTED_PATTERN.test(err.message)) {
      throw new ContractAlreadyMintedError(`Certificate already minted for ${learner}/${course}`);
    }
    throw err;
  }
}

export async function hasCertificateOnChain(learner: string, course: string): Promise<boolean> {
  const { result } = await getReadClient().has_certificate({ learner, course });
  return result;
}

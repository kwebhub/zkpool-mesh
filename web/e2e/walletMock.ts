import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import {
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  signTransaction,
} from "@solana/kit";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KEYPAIR_PATH = path.resolve(__dirname, "../../solana/id.json");
const RPC_URL = process.env.VITE_RPC_URL || "http://localhost:8899";

export async function installWalletMock(page: Page): Promise<string> {
  const raw = JSON.parse(fs.readFileSync(KEYPAIR_PATH, "utf8")) as number[];
  const signer = await createKeyPairSignerFromBytes(new Uint8Array(raw));
  const rpc = createSolanaRpc(RPC_URL);

  await page.exposeFunction("__e2eSignAndSend", async (wireBytesArray: number[]) => {
    const wireBytes = new Uint8Array(wireBytesArray);
    const decodedTx = getTransactionDecoder().decode(wireBytes);
    const signedTx = await signTransaction([signer.keyPair], decodedTx);
    const signedBase64 = getBase64EncodedWireTransaction(signedTx);

    let signature: Awaited<ReturnType<ReturnType<typeof rpc.sendTransaction>["send"]>>;
    try {
      signature = await rpc
        .sendTransaction(signedBase64, { encoding: "base64", preflightCommitment: "confirmed" })
        .send();
    } catch (err: unknown) {
      const ctx = (err as { context?: unknown })?.context;
      console.error(
        "RPC sendTransaction failed:",
        JSON.stringify(ctx, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2),
      );
      throw err;
    }

    for (let i = 0; i < 30; i++) {
      const { value } = await rpc.getSignatureStatuses([signature]).send();
      const status = value[0];
      if (status?.err) {
        throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return signature;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Transaction confirmation timeout: ${signature}`);
  });

  await page.addInitScript((pubkeyStr: string) => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

    const provider = {
      name: "Phantom",
      publicKey: null as { toBase58(): string } | null,
      isConnected: false,
      async connect() {
        provider.publicKey = { toBase58: () => pubkeyStr };
        provider.isConnected = true;
        return { publicKey: provider.publicKey };
      },
      async disconnect() {
        provider.publicKey = null;
        provider.isConnected = false;
      },
      async signAndSendTransaction(tx: { serialize(): Uint8Array }) {
        const bytes = Array.from(tx.serialize());
        const signFn = (window as unknown as {
          __e2eSignAndSend: (b: number[]) => Promise<string>;
        }).__e2eSignAndSend;
        const signature = await signFn(bytes);
        return { signature };
      },
      on(event: string, handler: (...args: unknown[]) => void) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(handler);
      },
      off(event: string, handler: (...args: unknown[]) => void) {
        listeners.get(event)?.delete(handler);
      },
    };

    (window as unknown as Record<string, unknown>).phantom = { solana: provider };
    (window as unknown as Record<string, unknown>).solana = provider;
  }, signer.address);

  return signer.address;
}

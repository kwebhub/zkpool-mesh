//! Frontend constants — must match `spec.json` and on-chain constants.
//!
//! Loaded at build/dev time from root `.env` (`envDir: ".."` in `vite.config.ts`).

import { address, type Address } from "@solana/kit";

function requiredEnv(name: "PROGRAM_ID" | "VERIFIER_PROGRAM_ID" | "POOL_ADDRESS"): string {
  const val = import.meta.env[name];
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

/** Browser RPC endpoint (`VITE_RPC_URL` from `.env`, defaults to local validator). */
export const RPC_URL: string = import.meta.env.VITE_RPC_URL || "http://localhost:8899";

/** `zk_pool` program ID — synced from `.env` (`PROGRAM_ID`). */
export const ZK_POOL_PROGRAM_ID: Address = address(requiredEnv("PROGRAM_ID"));

/** Verifier program ID — synced from `.env` (`VERIFIER_PROGRAM_ID`). */
export const VERIFIER_PROGRAM_ID: Address = address(requiredEnv("VERIFIER_PROGRAM_ID"));

/** Pool PDA — synced from `.env` (`POOL_ADDRESS`). */
export const POOL_PDA: Address = address(requiredEnv("POOL_ADDRESS"));

/** Merkle tree depth — must match `spec.json` and on-chain constant. */
export const TREE_DEPTH = 20;

/**
 * Number of splits per deposit — must match `spec.json` (`circuit.split_count`)
 * and on-chain `constants::SPLIT_COUNT`.
 */
export const SPLIT_COUNT = 3;

/** Groth16 proof size in bytes — must match on-chain `constants::PROOF_LEN`. */
export const PROOF_LEN = 388;

/** Solana Compute Budget program address. */
export const COMPUTE_BUDGET_PROGRAM_ID: Address = address(
  "ComputeBudget111111111111111111111111111111",
);

/** Compute unit limit required for on-chain Groth16 alt_bn128 verification. */
export const WITHDRAW_COMPUTE_UNIT_LIMIT = 1_400_000;

/** Minimum deposit in lamports — must match `constants::MIN_DEPOSIT_AMOUNT`. */
export const MIN_DEPOSIT_AMOUNT = 1_000_000n;

/** Lamports per SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

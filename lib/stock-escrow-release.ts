// Auto-releases held Base B20 tokenized stocks from StockHandleEscrow when
// the intended recipient signs into Splitsy for the first time.
//
// Mirrors lib/escrow-release.ts:
//   - Best-effort throughout: NEVER throws into a login path.
//   - Checks onchain `deposits(id)` before spending Base ETH gas to relay.
//   - Uses the same `splitsy`/`escrow-releaser` Privy wallet on Base (funded
//     with a small amount of Base ETH for gas) and `ESCROW_ATTESTER_PRIVATE_KEY`
//     to sign EIP-712 `Release(id, to, deadline)` under `"Splitsy StockHandleEscrow"`.
import { privateKeyToAccount } from "viem/accounts";
import { BASE } from "./base-chain.ts";
import { getBasePublicClient } from "./base-stocks.ts";
import {
  encodeStockRelease,
  RELEASE_TYPES,
  STOCK_HANDLE_ESCROW_ABI,
  stockEscrowRevertReason,
  stockReleaseDomain,
} from "./stock-escrow.ts";
import type { IdentityProvider } from "./types.ts";

const RELEASE_WINDOW_SECONDS = 600n;

export type StockReleaseDeps = {
  getOpenDeposits: (
    provider: string,
    handle: string,
  ) => Promise<{ escrow_address: string; deposit_id: string; token_symbol: string }[]>;
  signRelease: (escrowAddress: string, depositId: string, to: string, deadline: bigint) => Promise<string>;
  relay: (escrowAddress: string, depositId: string, callData: `0x${string}`) => Promise<{ txHash: string | null }>;
  markReleased: (escrowAddress: string, depositId: string, txHash: string | null) => Promise<void>;
};

async function signStockRelease(
  escrowAddress: string,
  depositId: string,
  to: string,
  deadline: bigint,
): Promise<string> {
  // Prefer a dedicated Base stock attester key so a key leak on one rail cannot
  // affect the other; on testnet fall back to ESCROW_ATTESTER_PRIVATE_KEY.
  const key =
    (process.env.STOCK_ESCROW_ATTESTER_PRIVATE_KEY ??
      (BASE.network === "testnet" ? process.env.ESCROW_ATTESTER_PRIVATE_KEY : "") ??
      "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("Missing or malformed STOCK_ESCROW_ATTESTER_PRIVATE_KEY");
  }
  const account = privateKeyToAccount(key as `0x${string}`);
  return account.signTypedData({
    domain: stockReleaseDomain(BASE.chainId, escrowAddress as `0x${string}`),
    types: RELEASE_TYPES,
    primaryType: "Release",
    message: { id: BigInt(depositId), to: to as `0x${string}`, deadline },
  });
}

const realDeps: StockReleaseDeps = {
  getOpenDeposits: async (provider, handle) => {
    const { getOpenStockDeposits } = await import("./stock-escrow-repo.ts");
    return getOpenStockDeposits(provider, handle);
  },
  signRelease: signStockRelease,
  relay: async (escrowAddress, depositId, callData) => {
    const client = getBasePublicClient();
    const held = await client.readContract({
      address: escrowAddress as `0x${string}`,
      abi: STOCK_HANDLE_ESCROW_ABI,
      functionName: "deposits",
      args: [BigInt(depositId)],
    });
    // deposits() returns [depositor, expiresAt, token, handleHash, amount]
    const amount = held[4];
    if (amount === 0n) {
      throw new Error(`Base stock deposit ${depositId} is no longer held by ${escrowAddress}`);
    }

    const { getOrCreateWallet, walletProviderName } = await import("./wallet-provider.ts");
    if (walletProviderName() !== "privy") {
      throw new Error("Base stock escrow release requires the Privy wallet stack");
    }
    const releaser = await getOrCreateWallet("splitsy", "escrow-releaser");
    if (!releaser) throw new Error("No escrow-releaser wallet configured");

    const { sendQuorumCallOnBase } = await import("./privy-wallet.ts");
    const tx = await sendQuorumCallOnBase(releaser.walletId, escrowAddress as `0x${string}`, callData, 8_000);
    return { txHash: tx.txHash ?? tx.id };
  },
  markReleased: async (escrowAddress, depositId, txHash) => {
    const { markStockDepositReleased } = await import("./stock-escrow-repo.ts");
    return markStockDepositReleased(escrowAddress, depositId, txHash);
  },
};

export async function releaseStockEscrowForHandle(
  userId: string,
  provider: IdentityProvider,
  handle: string,
  walletAddress: string | null,
  deps: StockReleaseDeps = realDeps,
): Promise<void> {
  if (!walletAddress) return;

  try {
    const deposits = await deps.getOpenDeposits(provider, handle);
    for (const deposit of deposits) {
      try {
        const deadline = BigInt(Math.floor(Date.now() / 1000)) + RELEASE_WINDOW_SECONDS;
        const signature = await deps.signRelease(
          deposit.escrow_address,
          deposit.deposit_id,
          walletAddress,
          deadline,
        );
        const callData = encodeStockRelease(
          BigInt(deposit.deposit_id),
          walletAddress as `0x${string}`,
          deadline,
          signature as `0x${string}`,
        );
        const { txHash } = await deps.relay(deposit.escrow_address, deposit.deposit_id, callData);
        await deps.markReleased(deposit.escrow_address, deposit.deposit_id, txHash);
      } catch (releaseErr) {
        console.error(
          `Base stock escrow release for ${provider}:${handle} failed for deposit ${deposit.deposit_id} (${deposit.token_symbol}):`,
          stockEscrowRevertReason(releaseErr) ?? "",
          releaseErr,
        );
      }
    }
  } catch (err) {
    console.error(
      `Base stock escrow release pass for ${provider}:${handle} failed (login continues, user ${userId}):`,
      err,
    );
  }
}

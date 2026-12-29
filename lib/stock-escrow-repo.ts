import { createSupabaseServerClient } from "./supabase.ts";
import { normalizeHandle } from "./iou.ts";
import { BASE } from "./base-chain.ts";

export type StockEscrowDepositRow = {
  escrow_address: string;
  deposit_id: string;
  chain_id: number;
  token_address: string;
  token_symbol: string;
  provider: string;
  handle: string;
  depositor_address: string;
  raw_amount: string;
  ui_shares: string;
  status: "open" | "released" | "reclaimed";
  tx_hash: string | null;
  release_tx_hash: string | null;
  created_at: string;
  released_at: string | null;
};

function requireClient() {
  const client = createSupabaseServerClient();
  if (!client) throw new Error("Supabase is not configured");
  return client;
}

export async function recordStockEscrowDeposit(input: {
  escrowAddress: string;
  depositId: string;
  tokenAddress: string;
  tokenSymbol: string;
  provider: string;
  handle: string;
  depositorAddress: string;
  rawAmount: string;
  uiShares: string;
  txHash: string | null;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.from("base_stock_escrow_deposits").upsert(
    {
      escrow_address: input.escrowAddress.toLowerCase(),
      deposit_id: input.depositId,
      chain_id: BASE.chainId,
      token_address: input.tokenAddress.toLowerCase(),
      token_symbol: input.tokenSymbol,
      provider: input.provider.toLowerCase(),
      handle: normalizeHandle(input.handle),
      depositor_address: input.depositorAddress.toLowerCase(),
      raw_amount: input.rawAmount,
      ui_shares: input.uiShares,
      status: "open",
      tx_hash: input.txHash,
    },
    { onConflict: "escrow_address,deposit_id" },
  );
  if (error) throw new Error(`Failed to record Base stock escrow deposit: ${error.message}`);
}

export async function getOpenStockDeposits(
  provider: string,
  handle: string,
): Promise<StockEscrowDepositRow[]> {
  const client = createSupabaseServerClient();
  if (!client) return [];
  const { data, error } = await client
    .from("base_stock_escrow_deposits")
    .select("*")
    .eq("chain_id", BASE.chainId)
    .eq("provider", provider.toLowerCase())
    .eq("handle", normalizeHandle(handle))
    .eq("status", "open")
    .order("created_at", { ascending: true });
  if (error) throw new Error(`Failed to read open Base stock deposits: ${error.message}`);
  return (data as StockEscrowDepositRow[]) ?? [];
}

export async function getDepositorOpenStockDeposits(
  depositorAddress: string,
): Promise<StockEscrowDepositRow[]> {
  const client = createSupabaseServerClient();
  if (!client) return [];
  const { data, error } = await client
    .from("base_stock_escrow_deposits")
    .select("*")
    .eq("chain_id", BASE.chainId)
    .eq("depositor_address", depositorAddress.toLowerCase())
    .eq("status", "open")
    .order("created_at", { ascending: false });
  if (error) return [];
  return (data as StockEscrowDepositRow[]) ?? [];
}

/**
 * Fetch open & released stock escrow deposits sent TO a social user's
 * (provider, handle) so they can see who sent them stocks and track the
 * deposit/release transactions even after auto-release on sign-in.
 */
export async function getRecipientStockDeposits(
  provider: string,
  handle: string,
  limit = 25,
): Promise<StockEscrowDepositRow[]> {
  const client = createSupabaseServerClient();
  if (!client) return [];
  const { data, error } = await client
    .from("base_stock_escrow_deposits")
    .select("*")
    .eq("chain_id", BASE.chainId)
    .eq("provider", provider.toLowerCase())
    .eq("handle", normalizeHandle(handle))
    .in("status", ["open", "released"])
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data as StockEscrowDepositRow[]) ?? [];
}

export async function markStockDepositReleased(
  escrowAddress: string,
  depositId: string,
  releaseTxHash: string | null,
): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from("base_stock_escrow_deposits")
    .update({
      status: "released",
      release_tx_hash: releaseTxHash,
      released_at: new Date().toISOString(),
    })
    .eq("escrow_address", escrowAddress.toLowerCase())
    .eq("deposit_id", depositId);
  if (error) throw new Error(`Failed to mark Base stock deposit released: ${error.message}`);
}

export async function markStockDepositReclaimed(
  escrowAddress: string,
  depositId: string,
  reclaimTxHash: string | null,
): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from("base_stock_escrow_deposits")
    .update({
      status: "reclaimed",
      release_tx_hash: reclaimTxHash,
      released_at: new Date().toISOString(),
    })
    .eq("escrow_address", escrowAddress.toLowerCase())
    .eq("deposit_id", depositId);
  if (error) throw new Error(`Failed to mark Base stock deposit reclaimed: ${error.message}`);
}

import { BASE } from "./base-chain.ts";
import { createSupabaseServerClient } from "./supabase.ts";

export type BaseStockTransferRow = {
  tx_hash: string;
  chain_id: number;
  token_address: string;
  token_symbol: string;
  from_address: string;
  to_address: string;
  raw_amount: string;
  ui_shares: string;
  sender_provider: string | null;
  sender_handle: string | null;
  sender_avatar_url: string | null;
  created_at: string;
};

/**
 * Best-effort journal write for a direct Base B20 stock transfer so both sender
 * and recipient see it immediately in history & activity. Never throws if
 * Supabase is unconfigured or the table hasn't been migrated yet.
 */
export async function recordBaseStockTransfer(input: {
  txHash: string;
  tokenAddress: string;
  tokenSymbol: string;
  fromAddress: string;
  toAddress: string;
  rawAmount: string;
  uiShares: string;
  senderProvider?: string | null;
  senderHandle?: string | null;
  senderAvatarUrl?: string | null;
}): Promise<void> {
  const client = createSupabaseServerClient();
  if (!client) return;
  const { error } = await client.from("base_stock_transfers").upsert(
    {
      tx_hash: input.txHash.toLowerCase(),
      chain_id: BASE.chainId,
      token_address: input.tokenAddress.toLowerCase(),
      token_symbol: input.tokenSymbol,
      from_address: input.fromAddress.toLowerCase(),
      to_address: input.toAddress.toLowerCase(),
      raw_amount: input.rawAmount,
      ui_shares: input.uiShares,
      sender_provider: input.senderProvider ?? null,
      sender_handle: input.senderHandle ?? null,
      sender_avatar_url: input.senderAvatarUrl ?? null,
    },
    { onConflict: "chain_id,tx_hash", ignoreDuplicates: true },
  );
  if (error) {
    console.error("[base_stock_transfers] failed to record transfer:", error.message);
  }
}

/**
 * Fetch recent direct Base B20 stock transfers where `walletAddress` is either
 * the sender or the recipient, newest first.
 */
export async function getWalletBaseStockTransfers(
  walletAddress: string,
  limit = 30,
): Promise<BaseStockTransferRow[]> {
  const client = createSupabaseServerClient();
  if (!client) return [];
  const addr = walletAddress.toLowerCase();
  // Validate before interpolating into PostgREST `.or(...)` filter syntax.
  if (!/^0x[0-9a-f]{40}$/.test(addr)) return [];
  const { data, error } = await client
    .from("base_stock_transfers")
    .select("*")
    .eq("chain_id", BASE.chainId)
    .or(`from_address.eq.${addr},to_address.eq.${addr}`)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data as BaseStockTransferRow[];
}

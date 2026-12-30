import { BASE } from "./base-chain.ts";
import { normalizeHandle } from "./iou.ts";
import { createSupabaseServerClient } from "./supabase.ts";

export type BaseStockAskRow = {
  id: string;
  chain_id: number;
  requester_address: string;
  requester_provider: string | null;
  requester_handle: string | null;
  requester_avatar_url: string | null;
  target_provider: string;
  target_handle: string;
  target_address: string | null;
  token_address: string;
  token_symbol: string;
  ui_shares: string;
  note: string;
  status: "open" | "paid" | "cancelled";
  paid_tx_hash: string | null;
  created_at: string;
  paid_at: string | null;
};

function requireClient() {
  const client = createSupabaseServerClient();
  if (!client) throw new Error("Supabase is not configured");
  return client;
}

export async function createStockAsk(input: {
  requesterAddress: string;
  requesterProvider: string | null;
  requesterHandle: string | null;
  requesterAvatarUrl: string | null;
  targetProvider: string;
  targetHandle: string;
  targetAddress: string | null;
  tokenAddress: string;
  tokenSymbol: string;
  uiShares: string;
  note: string;
}): Promise<BaseStockAskRow> {
  const client = requireClient();
  const targetHandle =
    input.targetProvider === "wallet"
      ? input.targetHandle.toLowerCase()
      : normalizeHandle(input.targetHandle);

  const { data, error } = await client
    .from("base_stock_asks")
    .insert({
      chain_id: BASE.chainId,
      requester_address: input.requesterAddress.toLowerCase(),
      requester_provider: input.requesterProvider ? input.requesterProvider.toLowerCase() : null,
      requester_handle: input.requesterHandle ? normalizeHandle(input.requesterHandle) : null,
      requester_avatar_url: input.requesterAvatarUrl ?? null,
      target_provider: input.targetProvider.toLowerCase(),
      target_handle: targetHandle,
      target_address: input.targetAddress ? input.targetAddress.toLowerCase() : null,
      token_address: input.tokenAddress.toLowerCase(),
      token_symbol: input.tokenSymbol,
      ui_shares: input.uiShares,
      note: input.note.trim().slice(0, 140),
      status: "open",
    })
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(`Failed to create stock ask: ${error?.message ?? "unknown error"}`);
  }
  return data as BaseStockAskRow;
}

export async function getStockAskById(id: string): Promise<BaseStockAskRow | null> {
  const client = createSupabaseServerClient();
  if (!client) return null;
  const { data, error } = await client
    .from("base_stock_asks")
    .select("*")
    .eq("id", id)
    .eq("chain_id", BASE.chainId)
    .maybeSingle();
  if (error || !data) return null;
  return data as BaseStockAskRow;
}

export async function getOpenStockAsksForUser(args: {
  walletAddresses: string[];
  provider?: string | null;
  handle?: string | null;
}): Promise<{ incoming: BaseStockAskRow[]; outgoing: BaseStockAskRow[] }> {
  const client = createSupabaseServerClient();
  if (!client) return { incoming: [], outgoing: [] };

  const wallets = [...new Set(args.walletAddresses.map((w) => w.toLowerCase()).filter(Boolean))];
  const normProvider = args.provider && args.provider !== "wallet" ? args.provider.toLowerCase() : null;
  const normHandle = args.handle && normProvider ? normalizeHandle(args.handle) : null;

  const queries: Promise<BaseStockAskRow[]>[] = [];

  // Incoming by target_address or wallet target_handle
  if (wallets.length > 0) {
    queries.push(
      Promise.resolve(
        client
          .from("base_stock_asks")
          .select("*")
          .eq("chain_id", BASE.chainId)
          .eq("status", "open")
          .in("target_address", wallets)
          .order("created_at", { ascending: false })
          .limit(30),
      ).then((r) => (r.data as BaseStockAskRow[]) ?? []),
    );
    queries.push(
      Promise.resolve(
        client
          .from("base_stock_asks")
          .select("*")
          .eq("chain_id", BASE.chainId)
          .eq("status", "open")
          .eq("target_provider", "wallet")
          .in("target_handle", wallets)
          .order("created_at", { ascending: false })
          .limit(30),
      ).then((r) => (r.data as BaseStockAskRow[]) ?? []),
    );
  }

  // Incoming by social (provider, handle)
  if (normProvider && normHandle) {
    queries.push(
      Promise.resolve(
        client
          .from("base_stock_asks")
          .select("*")
          .eq("chain_id", BASE.chainId)
          .eq("status", "open")
          .eq("target_provider", normProvider)
          .eq("target_handle", normHandle)
          .order("created_at", { ascending: false })
          .limit(30),
      ).then((r) => (r.data as BaseStockAskRow[]) ?? []),
    );
  }

  const outQueries: Promise<BaseStockAskRow[]>[] = [];
  if (wallets.length > 0) {
    outQueries.push(
      Promise.resolve(
        client
          .from("base_stock_asks")
          .select("*")
          .eq("chain_id", BASE.chainId)
          .eq("status", "open")
          .in("requester_address", wallets)
          .order("created_at", { ascending: false })
          .limit(30),
      ).then((r) => (r.data as BaseStockAskRow[]) ?? []),
    );
  }
  if (normProvider && normHandle) {
    outQueries.push(
      Promise.resolve(
        client
          .from("base_stock_asks")
          .select("*")
          .eq("chain_id", BASE.chainId)
          .eq("status", "open")
          .eq("requester_provider", normProvider)
          .eq("requester_handle", normHandle)
          .order("created_at", { ascending: false })
          .limit(30),
      ).then((r) => (r.data as BaseStockAskRow[]) ?? []),
    );
  }

  const [inResults, outResults] = await Promise.all([
    Promise.all(queries),
    Promise.all(outQueries),
  ]);

  const dedupeSort = (lists: BaseStockAskRow[][]) => {
    const map = new Map<string, BaseStockAskRow>();
    for (const list of lists) {
      for (const row of list) map.set(row.id, row);
    }
    return [...map.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  };

  return {
    incoming: dedupeSort(inResults),
    outgoing: dedupeSort(outResults),
  };
}

export async function isStockAskTxHashUsed(txHash: string): Promise<boolean> {
  const client = createSupabaseServerClient();
  if (!client) return false;
  const { data, error } = await client
    .from("base_stock_asks")
    .select("id")
    .eq("chain_id", BASE.chainId)
    .eq("paid_tx_hash", txHash.toLowerCase())
    .limit(1)
    .maybeSingle();
  if (error) return true; // fail closed on DB error to prevent replay
  return Boolean(data);
}

export async function markStockAskPaid(id: string, txHash: string): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from("base_stock_asks")
    .update({
      status: "paid",
      paid_tx_hash: txHash.toLowerCase(),
      paid_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("chain_id", BASE.chainId)
    .eq("status", "open");
  if (error) throw new Error(`Failed to mark stock ask paid: ${error.message}`);
}

export async function cancelStockAsk(id: string): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from("base_stock_asks")
    .update({ status: "cancelled" })
    .eq("id", id)
    .eq("chain_id", BASE.chainId);
  if (error) throw new Error(`Failed to cancel stock ask: ${error.message}`);
}

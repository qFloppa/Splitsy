import { getAddress, isAddress } from "viem";
import { BASE, BASE_LABEL, baseTxUrl } from "@/lib/base-chain";
import {
  getTokenizedStocksCatalog,
  readWalletStockTransfers,
  type TokenizedStockRecord,
} from "@/lib/base-stocks";
import { getProvenWalletAccount, getSessionUser } from "@/lib/session";
import { BASE_STOCK_ESCROW_ADDRESS } from "@/lib/stock-escrow";
import {
  getRecipientStockDeposits,
  type StockEscrowDepositRow,
} from "@/lib/stock-escrow-repo";
import { getWalletBaseStockTransfers } from "@/lib/stock-transfers-repo";
import type { AccountProvider } from "@/lib/types";
import { getUsersByWallets } from "@/lib/users-repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

export type StockActivityCounterparty = {
  address: string;
  handle: string | null;
  provider: AccountProvider | null;
  avatarUrl: string | null;
};

export type StockActivityItem = {
  id: string;
  direction: "in" | "out";
  source: "direct" | "escrow-released" | "escrow-pending";
  tokenAddress: string;
  symbol: string;
  name: string;
  underlyingTicker: string;
  iconUrl: string | null;
  uiShares: string;
  usdValue: number | null;
  counterparty: StockActivityCounterparty;
  txHash: string | null;
  explorerUrl: string | null;
  timestamp: string | null;
};

// Returns Base B20 tokenized stock activity (received & sent) for a user's
// wallet by merging three sources:
//   1. `base_stock_transfers` Supabase journal — instant record of direct
//      Splitsy stock transfers (works even before indexers catch up).
//   2. Onchain Base ERC-20 transfers via Blockscout v2 (with RPC fallback) —
//      covers ALL historical raw transfers & external transfers.
//   3. `base_stock_escrow_deposits` — attributes released escrow transfers
//      back to the human depositor_address and shows pending escrows.
//
// All counterparty addresses are batch-resolved via `getUsersByWallets` so
// Splitsy social users always display as their social handle (e.g. @alice).
export async function GET(request: Request) {
  const url = new URL(request.url);
  const queryWallet = url.searchParams.get("wallet")?.trim() ?? "";

  const user = await getSessionUser().catch(() => null);
  let targetWallet: `0x${string}` | null = null;
  if (queryWallet && isAddress(queryWallet)) {
    targetWallet = getAddress(queryWallet);
  } else if (user?.wallet_address && isAddress(user.wallet_address)) {
    targetWallet = getAddress(user.wallet_address);
  }

  if (!targetWallet && !user) {
    return Response.json({
      activity: [],
      network: {
        mode: BASE.network,
        chainId: BASE.chainId,
        label: BASE_LABEL,
        explorerUrl: BASE.explorerUrl,
      },
    });
  }

  try {
    const { stocks, byAddress } = await getTokenizedStocksCatalog();

    const walletOwnedBySession = Boolean(
      user &&
        targetWallet &&
        (user.wallet_address?.toLowerCase() === targetWallet.toLowerCase() ||
          (user.provider === "wallet" && user.provider_user_id.toLowerCase() === targetWallet.toLowerCase()) ||
          (await getProvenWalletAccount(user.id, targetWallet).catch(() => null))),
    );

    const [onchainTransfers, journalTransfers, recipientEscrows] = await Promise.all([
      targetWallet
        ? readWalletStockTransfers(targetWallet, stocks).catch(() => [])
        : Promise.resolve([]),
      targetWallet && walletOwnedBySession
        ? getWalletBaseStockTransfers(targetWallet).catch(() => [])
        : Promise.resolve([]),
      user && user.provider !== "wallet"
        ? getRecipientStockDeposits(user.provider, user.handle).catch(() => [])
        : Promise.resolve([]),
    ]);

    // Index released escrow tx hashes so onchain Transfer(escrow -> user) logs
    // are deduplicated and attributed to the real human depositor_address.
    const escrowByReleaseTx = new Map<string, StockEscrowDepositRow>();
    for (const dep of recipientEscrows) {
      if (dep.release_tx_hash) {
        escrowByReleaseTx.set(dep.release_tx_hash.toLowerCase(), dep);
      }
    }

    const rawItems: Array<{
      id: string;
      direction: "in" | "out";
      source: "direct" | "escrow-released" | "escrow-pending";
      tokenAddress: string;
      symbol: string;
      name: string;
      underlyingTicker: string;
      iconUrl: string | null;
      uiShares: string;
      usdValue: number | null;
      counterpartyAddress: string;
      txHash: string | null;
      timestamp: string | null;
    }> = [];

    const seenTxHashes = new Set<string>();
    const includedEscrowKeys = new Set<string>();
    const escrowAddrLower = BASE_STOCK_ESCROW_ADDRESS.toLowerCase();
    const selfLower = targetWallet?.toLowerCase() ?? "";

    // 1. Onchain transfers (Blockscout v2 / Base RPC) — authoritative chain history.
    for (const tx of onchainTransfers) {
      const txLower = tx.txHash.toLowerCase();
      seenTxHashes.add(txLower);

      const matchedEscrow = escrowByReleaseTx.get(txLower);
      if (matchedEscrow) {
        const key = `${matchedEscrow.escrow_address}:${matchedEscrow.deposit_id}`;
        includedEscrowKeys.add(key);
        rawItems.push({
          id: `escrow-${key}`,
          direction: "in",
          source: "escrow-released",
          tokenAddress: tx.tokenAddress,
          symbol: tx.symbol,
          name: tx.name,
          underlyingTicker: tx.underlyingTicker,
          iconUrl: tx.iconUrl,
          uiShares: tx.uiShares,
          usdValue: tx.usdValue,
          counterpartyAddress: matchedEscrow.depositor_address,
          txHash: tx.txHash,
          timestamp: matchedEscrow.released_at ?? tx.timestamp ?? matchedEscrow.created_at,
        });
        continue;
      }

      const isToEscrow =
        tx.direction === "out" &&
        tx.counterpartyAddress.toLowerCase() === escrowAddrLower;

      rawItems.push({
        id: tx.id,
        direction: tx.direction,
        source: isToEscrow ? "escrow-pending" : "direct",
        tokenAddress: tx.tokenAddress,
        symbol: tx.symbol,
        name: tx.name,
        underlyingTicker: tx.underlyingTicker,
        iconUrl: tx.iconUrl,
        uiShares: tx.uiShares,
        usdValue: tx.usdValue,
        counterpartyAddress: tx.counterpartyAddress,
        txHash: tx.txHash,
        timestamp: tx.timestamp,
      });
    }

    // 2. Direct transfer journal (catches brand-new transfers immediately before
    //    Blockscout indexes them, or if Blockscout is briefly unavailable).
    for (const row of journalTransfers) {
      const txLower = row.tx_hash.toLowerCase();
      if (seenTxHashes.has(txLower)) continue;
      seenTxHashes.add(txLower);

      const stock: TokenizedStockRecord | undefined = byAddress.get(row.token_address.toLowerCase());
      const inbound = row.to_address.toLowerCase() === selfLower;
      const counterpartyAddress = inbound ? row.from_address : row.to_address;
      const numShares = Number(row.ui_shares);
      const usdValue =
        stock?.navPrice !== null && stock?.navPrice !== undefined && Number.isFinite(numShares)
          ? Number((numShares * stock.navPrice).toFixed(2))
          : null;

      rawItems.push({
        id: `journal-${txLower}`,
        direction: inbound ? "in" : "out",
        source: "direct",
        tokenAddress: stock?.contractAddress ?? row.token_address,
        symbol: stock?.symbol ?? row.token_symbol,
        name: stock?.name ?? row.token_symbol,
        underlyingTicker: stock?.underlyingTicker ?? row.token_symbol.replace(/c$/, ""),
        iconUrl: stock?.iconUrl ?? null,
        uiShares: row.ui_shares,
        usdValue,
        counterpartyAddress,
        txHash: row.tx_hash,
        timestamp: row.created_at,
      });
    }

    // 3. Recipient escrow deposits (pending or released outside the recent page).
    for (const dep of recipientEscrows) {
      const key = `${dep.escrow_address}:${dep.deposit_id}`;
      if (includedEscrowKeys.has(key)) continue;
      const hash = dep.status === "released" ? dep.release_tx_hash ?? dep.tx_hash : dep.tx_hash;
      if (hash && seenTxHashes.has(hash.toLowerCase())) continue;

      const stock: TokenizedStockRecord | undefined = byAddress.get(dep.token_address.toLowerCase());
      const numShares = Number(dep.ui_shares);
      const usdValue =
        stock?.navPrice !== null && stock?.navPrice !== undefined && Number.isFinite(numShares)
          ? Number((numShares * stock.navPrice).toFixed(2))
          : null;

      rawItems.push({
        id: `escrow-${key}`,
        direction: "in",
        source: dep.status === "released" ? "escrow-released" : "escrow-pending",
        tokenAddress: stock?.contractAddress ?? dep.token_address,
        symbol: stock?.symbol ?? dep.token_symbol,
        name: stock?.name ?? dep.token_symbol,
        underlyingTicker: stock?.underlyingTicker ?? dep.token_symbol.replace(/c$/, ""),
        iconUrl: stock?.iconUrl ?? null,
        uiShares: dep.ui_shares,
        usdValue,
        counterpartyAddress: dep.depositor_address,
        txHash: hash,
        timestamp: dep.released_at ?? dep.created_at,
      });
    }

    const journalByTx = new Map(journalTransfers.map((r) => [r.tx_hash.toLowerCase(), r]));

    // Resolve counterparty addresses to Splitsy social handles ONLY for
    // authenticated sessions (matches /api/identity's session gate).
    const usersByWallet = user
      ? await getUsersByWallets(rawItems.map((i) => i.counterpartyAddress))
      : new Map();

    const activity: StockActivityItem[] = rawItems
      .map((item) => {
        const matchedUser = usersByWallet.get(item.counterpartyAddress.toLowerCase());
        const journalRow = item.txHash ? journalByTx.get(item.txHash.toLowerCase()) : undefined;
        // For inbound direct transfers sent from a user's browser wallet while
        // signed into Splitsy socially, fall back to the journaled sender identity.
        const fallbackSender =
          !matchedUser &&
          item.direction === "in" &&
          journalRow?.sender_handle &&
          journalRow?.sender_provider
            ? {
                handle: journalRow.sender_handle,
                provider: journalRow.sender_provider as AccountProvider,
                avatarUrl: journalRow.sender_avatar_url,
              }
            : null;
        return {
          id: item.id,
          direction: item.direction,
          source: item.source,
          tokenAddress: item.tokenAddress,
          symbol: item.symbol,
          name: item.name,
          underlyingTicker: item.underlyingTicker,
          iconUrl: item.iconUrl,
          uiShares: item.uiShares,
          usdValue: item.usdValue,
          counterparty: {
            address: item.counterpartyAddress,
            handle: matchedUser?.handle ?? fallbackSender?.handle ?? null,
            provider: matchedUser?.provider ?? fallbackSender?.provider ?? null,
            avatarUrl: matchedUser?.avatarUrl ?? fallbackSender?.avatarUrl ?? null,
          },
          txHash: item.txHash,
          explorerUrl: item.txHash ? baseTxUrl(item.txHash) : null,
          timestamp: item.timestamp,
        };
      })
      .sort((a, b) => {
        const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
        const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
        return tb - ta;
      })
      .slice(0, 30);

    return Response.json(
      {
        network: {
          mode: BASE.network,
          chainId: BASE.chainId,
          label: BASE_LABEL,
          explorerUrl: BASE.explorerUrl,
        },
        activity,
      },
      {
        headers: {
          "Cache-Control": "private, max-age=10, stale-while-revalidate=20",
        },
      },
    );
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : "Could not load Base stock activity.",
        activity: [],
      },
      { status: 502 },
    );
  }
}

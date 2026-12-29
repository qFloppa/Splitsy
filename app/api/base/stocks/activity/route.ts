import { getAddress, isAddress } from "viem";
import { BASE, BASE_LABEL, baseTxUrl } from "@/lib/base-chain";
import {
  getTokenizedStocksCatalog,
  readWalletStockTransfers,
  type TokenizedStockRecord,
} from "@/lib/base-stocks";
import { getSessionUser } from "@/lib/session";
import { BASE_STOCK_ESCROW_ADDRESS } from "@/lib/stock-escrow";
import {
  getRecipientStockDeposits,
  type StockEscrowDepositRow,
} from "@/lib/stock-escrow-repo";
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

// Returns recent Base B20 tokenized stock activity (received & sent) for a
// user's wallet, enriched with:
//   1. Escrow deposit/release records for the signed-in social user's handle
//      (so a recipient always sees who sent them stocks even after auto-release
//      or outside the recent onchain log window).
//   2. Recent onchain B20 Transfer logs on Base for direct transfers.
//   3. Reverse wallet -> social handle lookup so counterparties render as
//      "@alice" instead of raw 0x addresses whenever they are Splitsy users.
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
    return Response.json({ activity: [], network: { mode: BASE.network, chainId: BASE.chainId, label: BASE_LABEL, explorerUrl: BASE.explorerUrl } });
  }

  try {
    const { stocks, byAddress } = await getTokenizedStocksCatalog();

    const [onchainTransfers, recipientEscrows] = await Promise.all([
      targetWallet
        ? readWalletStockTransfers(targetWallet, stocks).catch(() => [])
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

    const includedEscrowKeys = new Set<string>();
    const escrowAddrLower = BASE_STOCK_ESCROW_ADDRESS.toLowerCase();

    for (const tx of onchainTransfers) {
      const matchedEscrow = escrowByReleaseTx.get(tx.txHash.toLowerCase());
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

      // Skip outbound transfers to the escrow contract if it's an escrow deposit
      // (those are tracked separately under open escrows in the composer).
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

    // Add any recipient escrow deposits (open or older released) not already
    // represented in the recent onchain log window.
    for (const dep of recipientEscrows) {
      const key = `${dep.escrow_address}:${dep.deposit_id}`;
      if (includedEscrowKeys.has(key)) continue;
      const stock: TokenizedStockRecord | undefined = byAddress.get(dep.token_address.toLowerCase());
      const numShares = Number(dep.ui_shares);
      const usdValue =
        stock?.navPrice !== null && stock?.navPrice !== undefined && Number.isFinite(numShares)
          ? Number((numShares * stock.navPrice).toFixed(2))
          : null;
      const hash = dep.status === "released" ? dep.release_tx_hash ?? dep.tx_hash : dep.tx_hash;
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

    // Resolve all counterparty addresses to Splitsy social handles in one batch.
    const usersByWallet = await getUsersByWallets(rawItems.map((i) => i.counterpartyAddress));

    const activity: StockActivityItem[] = rawItems
      .map((item) => {
        const matchedUser = usersByWallet.get(item.counterpartyAddress.toLowerCase());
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
            handle: matchedUser?.handle ?? null,
            provider: matchedUser?.provider ?? null,
            avatarUrl: matchedUser?.avatarUrl ?? null,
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
          "Cache-Control": "private, max-age=15, stale-while-revalidate=30",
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

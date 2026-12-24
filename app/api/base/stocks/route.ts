import { BASE, BASE_LABEL } from "@/lib/base-chain";
import {
  getTokenizedStocksCatalog,
  readBaseEthBalance,
  readWalletStockHoldings,
} from "@/lib/base-stocks";
import { getSessionUser } from "@/lib/session";
import { getAddress, isAddress } from "viem";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Public catalog of Coinbase-issued B20 tokenized stocks on Base, optionally
// enriched with the signed-in user's (or connected browser wallet's) live
// onchain balances via Base multicall3 (`balanceOf` + `balanceOfUI`).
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

  try {
    const { stocks } = await getTokenizedStocksCatalog();

    let holdings: Awaited<ReturnType<typeof readWalletStockHoldings>> = {};
    let ethBalance: string | null = null;

    if (targetWallet) {
      const [h, eth] = await Promise.all([
        readWalletStockHoldings(targetWallet, stocks).catch(() => ({})),
        readBaseEthBalance(targetWallet).catch(() => null),
      ]);
      holdings = h;
      ethBalance = eth;
    }

    return Response.json(
      {
        network: {
          mode: BASE.network,
          chainId: BASE.chainId,
          label: BASE_LABEL,
          explorerUrl: BASE.explorerUrl,
        },
        wallet: targetWallet,
        ethBalance,
        stocks,
        holdings,
        fetchedAt: new Date().toISOString(),
      },
      {
        headers: {
          "Cache-Control": "private, max-age=15, stale-while-revalidate=45",
        },
      },
    );
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not load Coinbase Tokenized Stocks catalog.",
      },
      { status: 502 },
    );
  }
}

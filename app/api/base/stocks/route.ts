import { BASE, BASE_LABEL } from "@/lib/base-chain";
import {
  getBasePublicClient,
  getTokenizedStocksCatalog,
  readBaseEthBalance,
  readWalletStockHoldings,
} from "@/lib/base-stocks";
import { getProvenWalletAccount, getSessionUser } from "@/lib/session";
import {
  BASE_STOCK_ESCROW_ADDRESS,
  isStockEscrowConfigured,
  STOCK_HANDLE_ESCROW_ABI,
} from "@/lib/stock-escrow";
import {
  getDepositorOpenStockDeposits,
  markStockDepositReclaimed,
  type StockEscrowDepositRow,
} from "@/lib/stock-escrow-repo";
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
    let openEscrows: StockEscrowDepositRow[] = [];

    if (targetWallet) {
      // Only return off-chain open escrow rows (which carry recipient handles/emails)
      // when targetWallet is proven to belong to the signed-in session.
      const walletOwnedBySession = Boolean(
        user &&
          (user.wallet_address?.toLowerCase() === targetWallet.toLowerCase() ||
            (user.provider === "wallet" && user.provider_user_id.toLowerCase() === targetWallet.toLowerCase()) ||
            (await getProvenWalletAccount(user.id, targetWallet).catch(() => null))),
      );

      const [h, eth, esc] = await Promise.all([
        readWalletStockHoldings(targetWallet, stocks).catch(() => ({})),
        readBaseEthBalance(targetWallet).catch(() => null),
        walletOwnedBySession ? getDepositorOpenStockDeposits(targetWallet).catch(() => []) : Promise.resolve([]),
      ]);
      holdings = h;
      ethBalance = eth;

      // Verify each indexed open deposit against onchain StockHandleEscrow so
      // deposits already reclaimed or released onchain never show a stale
      // reclaim button that would revert.
      if (esc.length > 0) {
        const client = getBasePublicClient();
        const checks = await client
          .multicall({
            contracts: esc.map((dep) => ({
              address: getAddress(dep.escrow_address),
              abi: STOCK_HANDLE_ESCROW_ABI,
              functionName: "deposits" as const,
              args: [BigInt(dep.deposit_id)] as const,
            })),
            allowFailure: true,
          })
          .catch(() => null);

        if (checks) {
          const stillOpen: StockEscrowDepositRow[] = [];
          const stale: StockEscrowDepositRow[] = [];
          for (let i = 0; i < esc.length; i++) {
            const res = checks[i];
            const dep = esc[i];
            if (res?.status === "success") {
              const amount = (res.result as readonly [string, bigint, string, string, bigint])[4];
              if (amount > 0n) stillOpen.push(dep);
              else stale.push(dep);
            } else {
              // If the RPC call failed for this item, keep it rather than hiding prematurely
              stillOpen.push(dep);
            }
          }
          openEscrows = stillOpen;
          if (stale.length > 0) {
            await Promise.all(
              stale.map((dep) => markStockDepositReclaimed(dep.escrow_address, dep.deposit_id, null).catch(() => {})),
            );
          }
        } else {
          openEscrows = esc;
        }
      }
    }

    return Response.json(
      {
        network: {
          mode: BASE.network,
          chainId: BASE.chainId,
          label: BASE_LABEL,
          explorerUrl: BASE.explorerUrl,
        },
        escrow: {
          configured: isStockEscrowConfigured(),
          address: isStockEscrowConfigured() ? BASE_STOCK_ESCROW_ADDRESS : null,
          openDeposits: openEscrows,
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

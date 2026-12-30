import { cookies } from "next/headers";
import { getAddress, isAddress } from "viem";
import { BASE, BASE_LABEL } from "@/lib/base-chain";
import { getBasePublicClient } from "@/lib/base-stocks";
import { getSessionUser } from "@/lib/session";
import { verifyWalletUnlock, WALLET_UNLOCK_COOKIE } from "@/lib/session-core";
import {
  BASE_STOCK_ESCROW_ADDRESS,
  encodeStockReclaim,
  isStockEscrowConfigured,
  STOCK_HANDLE_ESCROW_ABI,
} from "@/lib/stock-escrow";
import { markStockDepositReclaimed } from "@/lib/stock-escrow-repo";
import { prepareForUser, relayForUser } from "@/lib/user-signed";
import { InsufficientFundsError, walletProviderName } from "@/lib/wallet-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Unconditionally reclaim an open Base StockHandleEscrow deposit back to its
 * depositor. Supports Privy user-signed relay (`prepare`/`ticket`) and marks
 * the index row `reclaimed` once Base confirms the receipt.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  if (!isStockEscrowConfigured()) {
    return Response.json({ error: "Base stock escrow is not configured." }, { status: 503 });
  }

  const secret = process.env.SESSION_SECRET ?? "";
  const unlockToken = (await cookies()).get(WALLET_UNLOCK_COOKIE)?.value ?? "";
  if (verifyWalletUnlock(unlockToken, secret, Date.now()) !== user.id) {
    return Response.json({ error: "locked" }, { status: 403 });
  }
  if (!user.circle_wallet_id || !user.wallet_address || !isAddress(user.wallet_address)) {
    return Response.json({ error: "Your wallet isn't provisioned yet." }, { status: 409 });
  }
  if (walletProviderName() !== "privy") {
    return Response.json({ error: "Reclaim via server requires a Privy wallet." }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as {
    escrowAddress?: unknown;
    depositId?: unknown;
    prepare?: unknown;
    ticket?: unknown;
    signature?: unknown;
    signedTransaction?: unknown;
  } | null;

  // Pin strictly to this deployment's StockHandleEscrow contract — never sign
  // or prepare calls against an arbitrary client-supplied contract address.
  if (
    typeof body?.escrowAddress === "string" &&
    body.escrowAddress.trim() !== "" &&
    body.escrowAddress.trim().toLowerCase() !== BASE_STOCK_ESCROW_ADDRESS.toLowerCase()
  ) {
    return Response.json({ error: "That isn't this deployment's Base stock escrow." }, { status: 400 });
  }
  const escrowAddr = BASE_STOCK_ESCROW_ADDRESS;
  const depositIdStr = typeof body?.depositId === "string" ? body.depositId.trim() : "";
  if (!/^\d+$/.test(depositIdStr)) {
    return Response.json({ error: "Invalid deposit id." }, { status: 400 });
  }

  const depositId = BigInt(depositIdStr);
  const from = getAddress(user.wallet_address);

  // Verify onchain that this user is the depositor and the deposit is still held
  const held = await getBasePublicClient()
    .readContract({
      address: escrowAddr,
      abi: STOCK_HANDLE_ESCROW_ABI,
      functionName: "deposits",
      args: [depositId],
    })
    .catch(() => null);

  if (!held || held[4] === 0n) {
    // Sync stale index row so the UI drops the reclaim button on refresh.
    await markStockDepositReclaimed(escrowAddr, depositIdStr, null).catch(() => {});
    return Response.json({ error: "That deposit has already been released or reclaimed." }, { status: 404 });
  }
  if (held[0].toLowerCase() !== from.toLowerCase()) {
    return Response.json({ error: "Only the original depositor can reclaim this deposit." }, { status: 403 });
  }

  const data = encodeStockReclaim(depositId);
  const context = `base-stock-reclaim:${BASE.chainId}:${escrowAddr.toLowerCase()}:${depositIdStr}`;

  if (body?.prepare === true) {
    try {
      return Response.json(
        await prepareForUser({
          walletId: user.circle_wallet_id,
          userId: user.id,
          to: escrowAddr,
          data,
          context,
          chain: "base",
        }),
      );
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : `Could not prepare reclaim on ${BASE_LABEL}.` },
        { status: 502 },
      );
    }
  }

  if (body?.ticket !== undefined) {
    const relayed = await relayForUser({
      ticket: body.ticket,
      signature: body.signature,
      signedTransaction: body.signedTransaction,
      userId: user.id,
      walletId: user.circle_wallet_id,
      context,
      pollMs: 8_000,
      chain: "base",
    }).catch((err) => err as Error);

    if (relayed instanceof Error) {
      if (relayed instanceof InsufficientFundsError) {
        return Response.json({ error: `Need a tiny bit of ETH on ${BASE_LABEL} to reclaim.` }, { status: 402 });
      }
      return Response.json({ error: relayed.message }, { status: 502 });
    }
    if ("error" in relayed) {
      return Response.json({ error: relayed.error }, { status: relayed.status });
    }

    const txHash = relayed.tx.txHash ?? relayed.tx.id;
    await markStockDepositReclaimed(escrowAddr, depositIdStr, txHash).catch(() => {});

    return Response.json({
      ok: true,
      txHash,
      explorerUrl: `${BASE.explorerUrl}/tx/${txHash}`,
    });
  }

  return Response.json({ error: "Sign the reclaim in your wallet prompt." }, { status: 409 });
}

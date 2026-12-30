import { erc20Abi, parseEventLogs } from "viem";
import {
  findVerifiedStock,
  getBasePublicClient,
  getTokenizedStocksCatalog,
  multiplierToWad,
  rawUnitsToUiShares,
} from "@/lib/base-stocks";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import { getProvenWalletAccount, getSessionUser } from "@/lib/session";
import { recordBaseStockTransfer } from "@/lib/stock-transfers-repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Verifies a browser-wallet direct B20 stock Transfer tx on Base from its
// receipt and journals it in `base_stock_transfers` so both sender and recipient
// see it immediately in their history & activity — including the sender's
// Splitsy social identity ONLY when the session actually controls `from`.
export async function POST(request: Request) {
  if (!(await checkResolveIpLimit(callerIp(request)))) {
    return Response.json({ error: "Too many requests — wait a moment." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as { txHash?: unknown } | null;
  const txHash = typeof body?.txHash === "string" ? body.txHash.trim() : "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return Response.json({ error: "Invalid transaction hash." }, { status: 400 });
  }

  try {
    const [{ byAddress }, receipt, user] = await Promise.all([
      getTokenizedStocksCatalog(),
      getBasePublicClient().getTransactionReceipt({ hash: txHash as `0x${string}` }),
      getSessionUser().catch(() => null),
    ]);

    if (receipt.status === "reverted") {
      return Response.json({ error: "Transaction reverted on Base." }, { status: 400 });
    }

    const logs = parseEventLogs({
      abi: erc20Abi,
      eventName: "Transfer",
      logs: receipt.logs,
    });

    const match = logs.find((l) => Boolean(findVerifiedStock(l.address, byAddress)));
    if (!match) {
      return Response.json({ error: "No verified B20 stock Transfer found in receipt." }, { status: 400 });
    }

    const stock = findVerifiedStock(match.address, byAddress)!;
    const rawAmount = match.args.value.toString();
    const uiShares = rawUnitsToUiShares(match.args.value, stock.decimals, multiplierToWad(stock.multiplier));

    // Only stamp social sender attribution when the signed-in user actually owns
    // `match.args.from` (their session wallet or a proven connected browser wallet).
    const fromLower = match.args.from.toLowerCase();
    let verifiedSender = false;
    if (user && user.provider !== "wallet") {
      if (user.wallet_address?.toLowerCase() === fromLower) {
        verifiedSender = true;
      } else {
        const proven = await getProvenWalletAccount(user.id, fromLower).catch(() => null);
        if (proven) verifiedSender = true;
      }
    }
    const socialSender = verifiedSender ? user : null;

    await recordBaseStockTransfer({
      txHash,
      tokenAddress: stock.contractAddress,
      tokenSymbol: stock.symbol,
      fromAddress: match.args.from,
      toAddress: match.args.to,
      rawAmount,
      uiShares,
      senderProvider: socialSender?.provider ?? null,
      senderHandle: socialSender?.handle ?? null,
      senderAvatarUrl: socialSender?.avatar_url ?? null,
    });

    return Response.json({ ok: true });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not record stock transfer." },
      { status: 502 },
    );
  }
}

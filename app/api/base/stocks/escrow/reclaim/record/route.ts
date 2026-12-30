import { parseEventLogs } from "viem";
import { getBasePublicClient } from "@/lib/base-stocks";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import { BASE_STOCK_ESCROW_ADDRESS, isStockEscrowConfigured, STOCK_HANDLE_ESCROW_ABI } from "@/lib/stock-escrow";
import { markStockDepositReclaimed } from "@/lib/stock-escrow-repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Records a browser-wallet (wagmi) StockHandleEscrow reclaim after verifying
 * the onchain `Reclaimed` event (or confirming the deposit is no longer held)
 * so the reclaim button disappears immediately from the sender's ledger.
 */
export async function POST(request: Request) {
  if (!isStockEscrowConfigured()) {
    return Response.json({ error: "Base stock escrow is not configured." }, { status: 503 });
  }
  if (!(await checkResolveIpLimit(callerIp(request)))) {
    return Response.json({ error: "Too many requests — wait a moment." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    escrowAddress?: unknown;
    depositId?: unknown;
    txHash?: unknown;
  } | null;

  if (
    typeof body?.escrowAddress === "string" &&
    body.escrowAddress.trim() !== "" &&
    body.escrowAddress.trim().toLowerCase() !== BASE_STOCK_ESCROW_ADDRESS.toLowerCase()
  ) {
    return Response.json({ error: "That isn't this deployment's Base stock escrow." }, { status: 400 });
  }
  const escrowAddr = BASE_STOCK_ESCROW_ADDRESS;
  const depositIdStr = typeof body?.depositId === "string" ? body.depositId.trim() : "";
  const txHash = typeof body?.txHash === "string" ? body.txHash.trim() : "";

  if (!/^\d+$/.test(depositIdStr)) {
    return Response.json({ error: "Invalid deposit id." }, { status: 400 });
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return Response.json({ error: "Invalid transaction hash." }, { status: 400 });
  }

  try {
    const client = getBasePublicClient();
    const receipt = await client.getTransactionReceipt({ hash: txHash as `0x${string}` });
    if (receipt.status !== "success") {
      return Response.json({ error: "Reclaim transaction reverted on Base." }, { status: 400 });
    }

    const logs = parseEventLogs({
      abi: STOCK_HANDLE_ESCROW_ABI,
      eventName: "Reclaimed",
      logs: receipt.logs,
    });
    const matched = logs.some(
      (l) =>
        l.address.toLowerCase() === escrowAddr.toLowerCase() &&
        l.args.id.toString() === depositIdStr,
    );

    if (!matched) {
      // Fallback: check onchain storage directly in case event parsing differed
      const held = await client
        .readContract({
          address: escrowAddr,
          abi: STOCK_HANDLE_ESCROW_ABI,
          functionName: "deposits",
          args: [BigInt(depositIdStr)],
        })
        .catch(() => null);
      if (!held || held[4] > 0n) {
        return Response.json({ error: "Deposit is still held onchain." }, { status: 400 });
      }
    }

    await markStockDepositReclaimed(escrowAddr, depositIdStr, txHash);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not record reclaim." },
      { status: 502 },
    );
  }
}

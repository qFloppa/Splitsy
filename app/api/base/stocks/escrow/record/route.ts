import { isAddress, parseEventLogs } from "viem";
import { BASE } from "@/lib/base-chain";
import {
  findVerifiedStock,
  getBasePublicClient,
  getTokenizedStocksCatalog,
  multiplierToWad,
  rawUnitsToUiShares,
} from "@/lib/base-stocks";
import { normalizeHandle, validHandle } from "@/lib/iou";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import {
  BASE_STOCK_ESCROW_ADDRESS,
  handleHash,
  isStockEscrowConfigured,
  STOCK_HANDLE_ESCROW_ABI,
} from "@/lib/stock-escrow";
import { recordStockEscrowDeposit } from "@/lib/stock-escrow-repo";
import type { IdentityProvider } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDERS: IdentityProvider[] = ["x", "discord", "email"];

/**
 * Records a browser-wallet (wagmi) StockHandleEscrow deposit after verifying
 * the onchain `Deposited` event from `txHash` on Base. Never trusts client
 * amounts, token addresses, or deposit IDs without matching the onchain log.
 */
export async function POST(request: Request) {
  if (!isStockEscrowConfigured()) {
    return Response.json({ error: "Base stock escrow is not configured." }, { status: 503 });
  }
  if (!(await checkResolveIpLimit(callerIp(request)))) {
    return Response.json({ error: "Too many requests — wait a moment." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    txHash?: unknown;
    provider?: unknown;
    handle?: unknown;
  } | null;

  const txHash = typeof body?.txHash === "string" ? body.txHash.trim() : "";
  const provider = body?.provider;
  const handleInput = typeof body?.handle === "string" ? body.handle.trim() : "";

  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return Response.json({ error: "Invalid transaction hash." }, { status: 400 });
  }
  if (typeof provider !== "string" || !PROVIDERS.includes(provider as IdentityProvider)) {
    return Response.json({ error: "Invalid provider." }, { status: 400 });
  }
  if (!validHandle(provider as IdentityProvider, handleInput)) {
    return Response.json({ error: "Invalid handle." }, { status: 400 });
  }

  const cleanHandle = normalizeHandle(handleInput);
  const expectedHash = handleHash(provider, cleanHandle).toLowerCase();

  try {
    const client = getBasePublicClient();
    const receipt = await client.getTransactionReceipt({ hash: txHash as `0x${string}` });
    if (receipt.status !== "success") {
      return Response.json({ error: "Deposit transaction reverted on Base." }, { status: 400 });
    }

    const logs = parseEventLogs({
      abi: STOCK_HANDLE_ESCROW_ABI,
      eventName: "Deposited",
      logs: receipt.logs,
    });
    const match = logs.find(
      (l) =>
        l.address.toLowerCase() === BASE_STOCK_ESCROW_ADDRESS.toLowerCase() &&
        l.args.handleHash.toLowerCase() === expectedHash,
    );
    if (!match) {
      return Response.json(
        { error: "No matching StockHandleEscrow deposit found in that transaction." },
        { status: 400 },
      );
    }

    const tokenAddress = match.args.token;
    if (!isAddress(tokenAddress)) {
      return Response.json({ error: "Invalid token in deposit log." }, { status: 400 });
    }

    const { byAddress } = await getTokenizedStocksCatalog().catch(() => ({ byAddress: new Map() }));
    const stock = findVerifiedStock(tokenAddress, byAddress);
    if (!stock) {
      return Response.json({ error: "Only verified Coinbase B20 tokenized stocks can be recorded." }, { status: 400 });
    }
    const decimals = stock.decimals;
    const mult = multiplierToWad(stock.multiplier);
    const uiShares = rawUnitsToUiShares(match.args.amount, decimals, mult);

    await recordStockEscrowDeposit({
      escrowAddress: BASE_STOCK_ESCROW_ADDRESS,
      depositId: match.args.id.toString(),
      tokenAddress: stock.contractAddress,
      tokenSymbol: stock.symbol,
      provider,
      handle: cleanHandle,
      depositorAddress: match.args.depositor,
      rawAmount: match.args.amount.toString(),
      uiShares,
      txHash,
    });

    return Response.json({
      ok: true,
      depositId: match.args.id.toString(),
      txHash,
      explorerUrl: `${BASE.explorerUrl}/tx/${txHash}`,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not verify deposit on Base." },
      { status: 502 },
    );
  }
}

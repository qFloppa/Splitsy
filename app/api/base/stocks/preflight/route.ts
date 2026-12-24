import { getAddress, isAddress } from "viem";
import {
  findVerifiedStock,
  getTokenizedStocksCatalog,
  multiplierToWad,
  preflightStockTransfer,
  uiSharesToRawUnits,
} from "@/lib/base-stocks";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Read-only onchain preflight for a Base B20 stock transfer.
 * Runs `balanceOf`, `uiMultiplier`, Base ETH gas check, and `simulateContract`
 * so compliance policy blocks, pauses, or balance shortfalls surface live
 * before the user ever opens a signing prompt.
 */
export async function POST(request: Request) {
  const allowed = await checkResolveIpLimit(callerIp(request));
  if (!allowed) {
    return Response.json({ error: "Too many checks — wait a moment." }, { status: 429 });
  }

  const user = await getSessionUser().catch(() => null);
  const body = (await request.json().catch(() => null)) as {
    tokenAddress?: unknown;
    from?: unknown;
    to?: unknown;
    shares?: unknown;
    rawAmount?: unknown;
  } | null;

  const tokenInput = typeof body?.tokenAddress === "string" ? body.tokenAddress.trim() : "";
  const toInput = typeof body?.to === "string" ? body.to.trim() : "";
  const fromInput =
    typeof body?.from === "string" && isAddress(body.from.trim())
      ? body.from.trim()
      : user?.wallet_address ?? "";

  if (!isAddress(tokenInput) || !isAddress(toInput) || !isAddress(fromInput)) {
    return Response.json({ error: "Invalid stock, sender, or recipient address." }, { status: 400 });
  }

  const from = getAddress(fromInput);
  const to = getAddress(toInput);
  if (from.toLowerCase() === to.toLowerCase()) {
    return Response.json({ ok: false, code: "self_transfer", message: "Recipient cannot be your own wallet." }, { status: 200 });
  }

  const { byAddress } = await getTokenizedStocksCatalog().catch(() => ({ byAddress: new Map() }));
  const stock = findVerifiedStock(tokenInput, byAddress);
  if (!stock) {
    return Response.json({ error: "Unverified stock contract." }, { status: 400 });
  }

  let rawUnits: bigint;
  try {
    if (typeof body?.rawAmount === "string" && /^\d+$/.test(body.rawAmount.trim())) {
      rawUnits = BigInt(body.rawAmount.trim());
    } else {
      rawUnits = uiSharesToRawUnits(
        typeof body?.shares === "string" ? body.shares : "",
        stock.decimals,
        multiplierToWad(stock.multiplier),
      );
    }
  } catch (err) {
    return Response.json(
      { ok: false, code: "invalid_amount", message: err instanceof Error ? err.message : "Enter a valid share amount." },
      { status: 200 },
    );
  }

  const result = await preflightStockTransfer({ stock, from, to, rawAmount: rawUnits });
  if (!result.ok) {
    return Response.json({ ok: false, code: result.code, message: result.message });
  }

  return Response.json({
    ok: true,
    rawUnits: rawUnits.toString(),
    rawBalance: result.rawBalance.toString(),
    uiMultiplierWad: result.uiMultiplierWad.toString(),
    ethBalanceWei: result.ethBalanceWei.toString(),
  });
}

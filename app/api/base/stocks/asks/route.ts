import { erc20Abi, getAddress, isAddress, parseEventLogs } from "viem";
import {
  findVerifiedStock,
  getBasePublicClient,
  getTokenizedStocksCatalog,
  multiplierToWad,
  uiSharesToRawUnits,
} from "@/lib/base-stocks";
import { normalizeHandle, validHandle } from "@/lib/iou";
import { getSessionUser } from "@/lib/session";
import {
  cancelStockAsk,
  createStockAsk,
  getOpenStockAsksForUser,
  getStockAskById,
  markStockAskPaid,
  type BaseStockAskRow,
} from "@/lib/stock-asks-repo";
import type { AccountProvider, IdentityProvider } from "@/lib/types";
import { getUserByProviderHandle } from "@/lib/users-repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type EnrichedStockAsk = BaseStockAskRow & {
  stockName: string;
  underlyingTicker: string;
  iconUrl: string | null;
  usdValue: number | null;
};

const HANDLE_PROVIDERS: IdentityProvider[] = ["x", "discord", "email"];

function enrichAsk(
  row: BaseStockAskRow,
  byAddress: Map<string, { name: string; underlyingTicker: string; iconUrl: string | null; navPrice: number | null }>,
): EnrichedStockAsk {
  const stock = byAddress.get(row.token_address.toLowerCase());
  const numShares = Number(row.ui_shares);
  const usdValue =
    stock?.navPrice !== null && stock?.navPrice !== undefined && Number.isFinite(numShares)
      ? Number((numShares * stock.navPrice).toFixed(2))
      : null;
  return {
    ...row,
    stockName: stock?.name ?? row.token_symbol,
    underlyingTicker: stock?.underlyingTicker ?? row.token_symbol.replace(/c$/, ""),
    iconUrl: stock?.iconUrl ?? null,
    usdValue,
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const queryWallet = url.searchParams.get("wallet")?.trim() ?? "";

  const user = await getSessionUser().catch(() => null);
  const walletAddresses: string[] = [];
  if (queryWallet && isAddress(queryWallet)) walletAddresses.push(getAddress(queryWallet));
  if (user?.wallet_address && isAddress(user.wallet_address)) walletAddresses.push(getAddress(user.wallet_address));

  if (walletAddresses.length === 0 && !user) {
    return Response.json({ incoming: [], outgoing: [] });
  }

  try {
    const [{ byAddress }, { incoming, outgoing }] = await Promise.all([
      getTokenizedStocksCatalog(),
      getOpenStockAsksForUser({
        walletAddresses,
        provider: user?.provider ?? null,
        handle: user?.handle ?? null,
      }),
    ]);

    return Response.json(
      {
        incoming: incoming.map((r) => enrichAsk(r, byAddress)),
        outgoing: outgoing.map((r) => enrichAsk(r, byAddress)),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not load stock asks.", incoming: [], outgoing: [] },
      { status: 502 },
    );
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser().catch(() => null);
  const body = (await request.json().catch(() => null)) as {
    tokenAddress?: unknown;
    shares?: unknown;
    provider?: unknown;
    target?: unknown;
    requesterAddress?: unknown;
    note?: unknown;
  } | null;

  const tokenInput = typeof body?.tokenAddress === "string" ? body.tokenAddress.trim() : "";
  const sharesInput = typeof body?.shares === "string" ? body.shares.trim() : "";
  const targetInput = typeof body?.target === "string" ? body.target.trim() : "";
  const noteInput = typeof body?.note === "string" ? body.note.trim() : "";
  const reqAddrInput = typeof body?.requesterAddress === "string" ? body.requesterAddress.trim() : "";

  const requesterAddress =
    reqAddrInput && isAddress(reqAddrInput)
      ? getAddress(reqAddrInput)
      : user?.wallet_address && isAddress(user.wallet_address)
        ? getAddress(user.wallet_address)
        : null;

  if (!requesterAddress) {
    return Response.json({ error: "Sign in or connect a wallet to ask for stocks." }, { status: 401 });
  }
  if (!isAddress(tokenInput)) {
    return Response.json({ error: "Select a valid tokenized stock." }, { status: 400 });
  }
  if (!targetInput) {
    return Response.json({ error: "Enter who you are asking." }, { status: 400 });
  }

  const { byAddress } = await getTokenizedStocksCatalog().catch(() => ({ byAddress: new Map() }));
  const stock = findVerifiedStock(tokenInput, byAddress);
  if (!stock) {
    return Response.json({ error: "Only verified Coinbase B20 tokenized stocks can be requested." }, { status: 400 });
  }

  try {
    uiSharesToRawUnits(sharesInput, stock.decimals, multiplierToWad(stock.multiplier));
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Enter a valid share quantity." },
      { status: 400 },
    );
  }

  let targetProvider: string;
  let targetHandle: string;
  let targetAddress: string | null = null;

  if (isAddress(targetInput)) {
    const addr = getAddress(targetInput);
    if (addr.toLowerCase() === requesterAddress.toLowerCase()) {
      return Response.json({ error: "You can't ask yourself for stocks." }, { status: 400 });
    }
    targetProvider = "wallet";
    targetHandle = addr.toLowerCase();
    targetAddress = addr.toLowerCase();
  } else {
    const prov =
      typeof body?.provider === "string" && HANDLE_PROVIDERS.includes(body.provider as IdentityProvider)
        ? (body.provider as IdentityProvider)
        : targetInput.includes("@") && targetInput.includes(".") && !targetInput.startsWith("@")
          ? "email"
          : "x";
    if (!validHandle(prov, targetInput)) {
      return Response.json({ error: `Enter a valid ${prov} handle or 0x address.` }, { status: 400 });
    }
    targetProvider = prov;
    targetHandle = normalizeHandle(targetInput);

    if (
      user &&
      user.provider === targetProvider &&
      normalizeHandle(user.handle) === targetHandle
    ) {
      return Response.json({ error: "You can't ask yourself for stocks." }, { status: 400 });
    }

    const found = await getUserByProviderHandle(prov as AccountProvider, targetHandle).catch(() => null);
    if (found?.wallet_address && isAddress(found.wallet_address)) {
      if (found.wallet_address.toLowerCase() === requesterAddress.toLowerCase()) {
        return Response.json({ error: "You can't ask yourself for stocks." }, { status: 400 });
      }
      targetAddress = found.wallet_address.toLowerCase();
    }
  }

  const socialRequester = user && user.provider !== "wallet" ? user : null;

  try {
    const created = await createStockAsk({
      requesterAddress,
      requesterProvider: socialRequester?.provider ?? null,
      requesterHandle: socialRequester?.handle ?? null,
      requesterAvatarUrl: socialRequester?.avatar_url ?? null,
      targetProvider,
      targetHandle,
      targetAddress,
      tokenAddress: stock.contractAddress,
      tokenSymbol: stock.symbol,
      uiShares: sharesInput,
      note: noteInput,
    });

    return Response.json({ ok: true, ask: enrichAsk(created, byAddress) });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not create stock request." },
      { status: 502 },
    );
  }
}

export async function PATCH(request: Request) {
  const user = await getSessionUser().catch(() => null);
  const body = (await request.json().catch(() => null)) as {
    id?: unknown;
    action?: unknown;
    txHash?: unknown;
    wallet?: unknown;
  } | null;

  const id = typeof body?.id === "string" ? body.id.trim() : "";
  const action = body?.action;
  if (!id || (action !== "paid" && action !== "cancel")) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const ask = await getStockAskById(id);
  if (!ask) {
    return Response.json({ error: "Stock request not found." }, { status: 404 });
  }
  if (ask.status !== "open") {
    return Response.json({ ok: true, status: ask.status });
  }

  if (action === "paid") {
    const txHash = typeof body?.txHash === "string" ? body.txHash.trim() : "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return Response.json({ error: "Invalid transaction hash." }, { status: 400 });
    }

    try {
      const receipt = await getBasePublicClient().getTransactionReceipt({ hash: txHash as `0x${string}` });
      if (receipt.status !== "success") {
        return Response.json({ error: "Transfer reverted on Base." }, { status: 400 });
      }
      const logs = parseEventLogs({
        abi: erc20Abi,
        eventName: "Transfer",
        logs: receipt.logs,
      });
      const matched = logs.some(
        (l) =>
          l.address.toLowerCase() === ask.token_address.toLowerCase() &&
          l.args.to.toLowerCase() === ask.requester_address.toLowerCase() &&
          l.args.value > 0n,
      );
      if (!matched) {
        return Response.json(
          { error: "Transaction does not transfer the requested stock to the requester." },
          { status: 400 },
        );
      }
      await markStockAskPaid(ask.id, txHash);
      return Response.json({ ok: true, status: "paid" });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Could not verify payment on Base." },
        { status: 502 },
      );
    }
  }

  // Cancel / decline: caller must be requester or target (by session or wallet).
  const callerWallets = new Set<string>();
  if (typeof body?.wallet === "string" && isAddress(body.wallet.trim())) {
    callerWallets.add(body.wallet.trim().toLowerCase());
  }
  if (user?.wallet_address && isAddress(user.wallet_address)) {
    callerWallets.add(user.wallet_address.toLowerCase());
  }

  const isRequester =
    callerWallets.has(ask.requester_address.toLowerCase()) ||
    Boolean(
      user &&
        ask.requester_provider &&
        ask.requester_handle &&
        user.provider === ask.requester_provider &&
        normalizeHandle(user.handle) === normalizeHandle(ask.requester_handle),
    );
  const isTarget =
    (ask.target_address && callerWallets.has(ask.target_address.toLowerCase())) ||
    (ask.target_provider === "wallet" && callerWallets.has(ask.target_handle.toLowerCase())) ||
    Boolean(
      user &&
        user.provider === ask.target_provider &&
        normalizeHandle(user.handle) === normalizeHandle(ask.target_handle),
    );

  if (!isRequester && !isTarget) {
    return Response.json({ error: "Only the requester or recipient can cancel this request." }, { status: 403 });
  }

  await cancelStockAsk(ask.id);
  return Response.json({ ok: true, status: "cancelled" });
}

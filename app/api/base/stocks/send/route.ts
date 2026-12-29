import { cookies } from "next/headers";
import { encodeFunctionData, getAddress, isAddress } from "viem";
import { BASE, BASE_LABEL } from "@/lib/base-chain";
import {
  B20_STOCK_ABI,
  findVerifiedStock,
  getTokenizedStocksCatalog,
  multiplierToWad,
  preflightStockTransfer,
  rawUnitsToUiShares,
  uiSharesToRawUnits,
} from "@/lib/base-stocks";
import { getSessionUser } from "@/lib/session";
import { verifyWalletUnlock, WALLET_UNLOCK_COOKIE } from "@/lib/session-core";
import { recordBaseStockTransfer } from "@/lib/stock-transfers-repo";
import { prepareForUser, relayForUser, userMustSign } from "@/lib/user-signed";
import { InsufficientFundsError, walletProviderName } from "@/lib/wallet-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Transfer a Coinbase-issued B20 tokenized stock on Base from the signed-in
// user's Splitsy wallet to any Base 0x address (resolved from a handle or pasted).
//
// Security properties enforced server-side on EVERY pass:
//   1. Session auth + PIN wallet-unlock cookie (same gate as /api/wallet/send).
//   2. Contract allowlist: `tokenAddress` MUST exist in Coinbase's official
//      Tokenized Stocks catalog; arbitrary ERC-20 contracts are refused.
//   3. Exact BigInt conversion from UI shares -> raw B20 units via onchain
//      `uiMultiplier()`, never float math.
//   4. Onchain `simulateContract(transfer)` preflight BEFORE preparing or signing
//      so B20 compliance policy blocks, pauses, or missing Base ETH gas fail
//      cleanly with zero wasted gas.
//   5. HMAC-signed `TxTicket` binds `{userId, walletId, context, transaction}`
//      including `chain_id: BASE.chainId`, verified + `ecrecover`'d before
//      broadcasting to Base.
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }
  if (!user.circle_wallet_id || !user.wallet_address || !isAddress(user.wallet_address)) {
    return Response.json({ error: "Your wallet isn't provisioned yet." }, { status: 409 });
  }

  const secret = process.env.SESSION_SECRET ?? "";
  const unlockToken = (await cookies()).get(WALLET_UNLOCK_COOKIE)?.value ?? "";
  if (verifyWalletUnlock(unlockToken, secret, Date.now()) !== user.id) {
    return Response.json({ error: "locked" }, { status: 403 });
  }

  if (walletProviderName() !== "privy") {
    return Response.json(
      { error: `Base tokenized stock transfers require a Privy wallet or connected browser wallet on ${BASE_LABEL}.` },
      { status: 404 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    tokenAddress?: unknown;
    to?: unknown;
    shares?: unknown;
    rawAmount?: unknown;
    prepare?: unknown;
    ticket?: unknown;
    signature?: unknown;
    signedTransaction?: unknown;
  } | null;

  const tokenInput = typeof body?.tokenAddress === "string" ? body.tokenAddress.trim() : "";
  const toInput = typeof body?.to === "string" ? body.to.trim() : "";
  const sharesInput = typeof body?.shares === "string" ? body.shares.trim() : "";

  if (!isAddress(tokenInput)) {
    return Response.json({ error: "Select a valid tokenized stock." }, { status: 400 });
  }
  if (!isAddress(toInput)) {
    return Response.json({ error: "Enter a valid Base (0x…) recipient address." }, { status: 400 });
  }

  const from = getAddress(user.wallet_address);
  const to = getAddress(toInput);
  if (from.toLowerCase() === to.toLowerCase()) {
    return Response.json({ error: "Recipient cannot be your own wallet address." }, { status: 400 });
  }

  // Strictly verify token against Coinbase's official B20 catalog.
  const { byAddress } = await getTokenizedStocksCatalog().catch(() => ({ byAddress: new Map() }));
  const stock = findVerifiedStock(tokenInput, byAddress);
  if (!stock) {
    return Response.json(
      { error: "Unrecognized token contract — only verified Coinbase B20 tokenized stocks are permitted here." },
      { status: 400 },
    );
  }

  // Determine exact raw B20 units. Prefer `rawAmount` if the client passed the
  // exact base-unit integer from a Max / pre-quoted transfer, otherwise derive
  // from UI shares using the stock's current multiplier.
  let rawUnits: bigint;
  try {
    if (typeof body?.rawAmount === "string" && /^\d+$/.test(body.rawAmount.trim())) {
      rawUnits = BigInt(body.rawAmount.trim());
      if (rawUnits <= 0n) throw new Error("Amount must be greater than zero.");
    } else {
      const fallbackMult = multiplierToWad(stock.multiplier);
      rawUnits = uiSharesToRawUnits(sharesInput, stock.decimals, fallbackMult);
    }
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Enter a valid share quantity." },
      { status: 400 },
    );
  }

  // Always run onchain preflight on prepare or direct send (catches pauses,
  // B20 compliance policy blocks, insufficient shares, and missing Base ETH gas).
  const isRelay = body?.ticket !== undefined;
  if (!isRelay) {
    const check = await preflightStockTransfer({ stock, from, to, rawAmount: rawUnits });
    if (!check.ok) {
      const status =
        check.code === "insufficient_stock" || check.code === "insufficient_eth_gas"
          ? 402
          : check.code === "paused"
            ? 503
            : 400;
      return Response.json({ error: check.message, code: check.code }, { status });
    }
  }

  const data = encodeFunctionData({
    abi: B20_STOCK_ABI,
    functionName: "transfer",
    args: [to, rawUnits],
  });

  // Context strictly binds chain, stock contract, recipient, and exact raw units.
  const context = `base-stock:${BASE.chainId}:${stock.contractAddress.toLowerCase()}:${to.toLowerCase()}:${rawUnits.toString()}`;

  if (body?.prepare === true) {
    try {
      const prepared = await prepareForUser({
        walletId: user.circle_wallet_id,
        userId: user.id,
        to: stock.contractAddress,
        data,
        context,
        chain: "base",
      });
      return Response.json({
        ...prepared,
        stock: {
          contractAddress: stock.contractAddress,
          symbol: stock.symbol,
          name: stock.name,
          rawUnits: rawUnits.toString(),
          uiShares: rawUnitsToUiShares(rawUnits, stock.decimals, multiplierToWad(stock.multiplier)),
        },
      });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : `Could not prepare ${stock.symbol} transfer on ${BASE_LABEL}.` },
        { status: 502 },
      );
    }
  }

  if (isRelay) {
    const relayed = await relayForUser({
      ticket: body?.ticket,
      signature: body?.signature,
      signedTransaction: body?.signedTransaction,
      userId: user.id,
      walletId: user.circle_wallet_id,
      context,
      pollMs: 8_000,
      chain: "base",
    }).catch((err) => err as Error);

    if (relayed instanceof Error) return failed(relayed);
    if ("error" in relayed) return Response.json({ error: relayed.error }, { status: relayed.status });
    return done(relayed.tx, {
      tokenAddress: stock.contractAddress,
      symbol: stock.symbol,
      from,
      to,
      rawAmount: rawUnits.toString(),
      uiShares: rawUnitsToUiShares(rawUnits, stock.decimals, multiplierToWad(stock.multiplier)),
      signedBy: "you",
      senderProvider: user.provider !== "wallet" ? user.provider : null,
      senderHandle: user.provider !== "wallet" ? user.handle : null,
      senderAvatarUrl: user.provider !== "wallet" ? user.avatar_url : null,
    });
  }

  if (await userMustSign(user.circle_wallet_id)) {
    return Response.json(
      { error: "This wallet is yours — sign the Base transfer in your wallet prompt." },
      { status: 409 },
    );
  }

  try {
    const { sendQuorumCallOnBase } = await import("@/lib/privy-wallet");
    const tx = await sendQuorumCallOnBase(user.circle_wallet_id, stock.contractAddress, data, 8_000);
    return done(tx, {
      tokenAddress: stock.contractAddress,
      symbol: stock.symbol,
      from,
      to,
      rawAmount: rawUnits.toString(),
      uiShares: rawUnitsToUiShares(rawUnits, stock.decimals, multiplierToWad(stock.multiplier)),
      signedBy: "splitsy",
      senderProvider: user.provider !== "wallet" ? user.provider : null,
      senderHandle: user.provider !== "wallet" ? user.handle : null,
      senderAvatarUrl: user.provider !== "wallet" ? user.avatar_url : null,
    });
  } catch (err) {
    return failed(err);
  }
}

async function done(
  tx: { id: string; state: string; txHash?: string | null },
  meta: {
    tokenAddress: `0x${string}`;
    symbol: string;
    from: `0x${string}`;
    to: `0x${string}`;
    rawAmount: string;
    uiShares: string;
    signedBy: "you" | "splitsy";
    senderProvider: string | null;
    senderHandle: string | null;
    senderAvatarUrl: string | null;
  },
) {
  if (tx.state === "FAILED" || tx.state === "DENIED" || tx.state === "CANCELLED") {
    return Response.json({ error: `${meta.symbol} transfer ${tx.state.toLowerCase()}.` }, { status: 502 });
  }
  const hash = tx.txHash ?? tx.id;
  if (/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    await recordBaseStockTransfer({
      txHash: hash,
      tokenAddress: meta.tokenAddress,
      tokenSymbol: meta.symbol,
      fromAddress: meta.from,
      toAddress: meta.to,
      rawAmount: meta.rawAmount,
      uiShares: meta.uiShares,
      senderProvider: meta.senderProvider,
      senderHandle: meta.senderHandle,
      senderAvatarUrl: meta.senderAvatarUrl,
    }).catch(() => {});
  }
  return Response.json({
    ok: true,
    txHash: hash,
    explorerUrl: `${BASE.explorerUrl}/tx/${hash}`,
    state: tx.state,
    signedBy: meta.signedBy,
  });
}

function failed(err: unknown) {
  if (err instanceof InsufficientFundsError) {
    return Response.json(
      { error: `Insufficient balance or ETH gas on ${BASE_LABEL}.`, code: "insufficient_funds" },
      { status: 402 },
    );
  }
  return Response.json(
    { error: err instanceof Error ? err.message : `Transfer failed on ${BASE_LABEL}.` },
    { status: 502 },
  );
}

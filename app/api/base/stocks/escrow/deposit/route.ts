import { cookies } from "next/headers";
import { encodeFunctionData, erc20Abi, getAddress, isAddress, parseEventLogs } from "viem";
import { BASE, BASE_LABEL } from "@/lib/base-chain";
import {
  findVerifiedStock,
  getBasePublicClient,
  getTokenizedStocksCatalog,
  multiplierToWad,
  rawUnitsToUiShares,
  uiSharesToRawUnits,
} from "@/lib/base-stocks";
import { normalizeHandle, validHandle } from "@/lib/iou";
import { getSessionUser } from "@/lib/session";
import { verifyWalletUnlock, WALLET_UNLOCK_COOKIE } from "@/lib/session-core";
import {
  BASE_STOCK_ESCROW_ADDRESS,
  encodeStockDeposit,
  handleHash,
  isStockEscrowConfigured,
  STOCK_HANDLE_ESCROW_ABI,
} from "@/lib/stock-escrow";
import { recordStockEscrowDeposit } from "@/lib/stock-escrow-repo";
import type { IdentityProvider } from "@/lib/types";
import { prepareForUser, relayForUser, userMustSign } from "@/lib/user-signed";
import { InsufficientFundsError, walletProviderName } from "@/lib/wallet-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDERS: IdentityProvider[] = ["x", "discord", "email"];

// Two-leg user-signed escrow deposit on Base:
//   Leg 1 (if allowance < rawUnits): approve(BASE_STOCK_ESCROW_ADDRESS, rawUnits)
//         -> returns { ok: true, more: true } so walletPost immediately runs Leg 2.
//   Leg 2: StockHandleEscrow.deposit(token, handleHash(provider, handle), rawUnits)
//         -> parses Deposited event from Base receipt and indexes in Supabase.
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  if (!isStockEscrowConfigured()) {
    return Response.json(
      { error: `Base stock escrow is not deployed on ${BASE_LABEL} yet.` },
      { status: 503 },
    );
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
    return Response.json(
      { error: `Base stock escrow requires a Privy wallet or browser wallet on ${BASE_LABEL}.` },
      { status: 404 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    tokenAddress?: unknown;
    provider?: unknown;
    handle?: unknown;
    shares?: unknown;
    rawAmount?: unknown;
    prepare?: unknown;
    ticket?: unknown;
    signature?: unknown;
    signedTransaction?: unknown;
  } | null;

  const tokenInput = typeof body?.tokenAddress === "string" ? body.tokenAddress.trim() : "";
  const provider = body?.provider;
  const handleInput = typeof body?.handle === "string" ? body.handle.trim() : "";

  if (!isAddress(tokenInput)) {
    return Response.json({ error: "Select a valid tokenized stock." }, { status: 400 });
  }
  if (typeof provider !== "string" || !PROVIDERS.includes(provider as IdentityProvider)) {
    return Response.json({ error: "Invalid identity provider." }, { status: 400 });
  }
  if (!validHandle(provider as IdentityProvider, handleInput)) {
    return Response.json({ error: `Invalid handle for ${provider}.` }, { status: 400 });
  }

  const { byAddress } = await getTokenizedStocksCatalog().catch(() => ({ byAddress: new Map() }));
  const stock = findVerifiedStock(tokenInput, byAddress);
  if (!stock) {
    return Response.json({ error: "Only verified Coinbase B20 tokenized stocks can be escrowed." }, { status: 400 });
  }
  if (stock.transferPaused) {
    return Response.json({ error: `Transfers for ${stock.symbol} are currently paused.` }, { status: 503 });
  }

  let rawUnits: bigint;
  try {
    if (typeof body?.rawAmount === "string" && /^\d+$/.test(body.rawAmount.trim())) {
      rawUnits = BigInt(body.rawAmount.trim());
      if (rawUnits <= 0n) throw new Error("Amount must be greater than zero.");
    } else {
      rawUnits = uiSharesToRawUnits(
        typeof body?.shares === "string" ? body.shares : "",
        stock.decimals,
        multiplierToWad(stock.multiplier),
      );
    }
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Enter a valid share quantity." },
      { status: 400 },
    );
  }

  const from = getAddress(user.wallet_address);
  const cleanHandle = normalizeHandle(handleInput);
  const hash = handleHash(provider, cleanHandle);
  const client = getBasePublicClient();

  const allowance = await client
    .readContract({
      address: stock.contractAddress,
      abi: erc20Abi,
      functionName: "allowance",
      args: [from, BASE_STOCK_ESCROW_ADDRESS],
    })
    .catch(() => 0n);

  const needsApprove = allowance < rawUnits;
  const leg = needsApprove ? "approve" : "deposit";
  const targetContract = needsApprove ? stock.contractAddress : BASE_STOCK_ESCROW_ADDRESS;
  const data = needsApprove
    ? encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [BASE_STOCK_ESCROW_ADDRESS, rawUnits],
      })
    : encodeStockDeposit(stock.contractAddress, hash, rawUnits);

  const context = `base-stock-escrow:${BASE.chainId}:${leg}:${stock.contractAddress.toLowerCase()}:${provider}:${cleanHandle}:${rawUnits.toString()}`;

  if (body?.prepare === true) {
    try {
      const prepared = await prepareForUser({
        walletId: user.circle_wallet_id,
        userId: user.id,
        to: targetContract,
        data,
        context,
        chain: "base",
      });
      return Response.json(prepared);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : `Could not prepare ${stock.symbol} escrow on ${BASE_LABEL}.` },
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
        return Response.json({ error: `Insufficient balance or ETH gas on ${BASE_LABEL}.` }, { status: 402 });
      }
      return Response.json({ error: relayed.message }, { status: 502 });
    }
    if ("error" in relayed) {
      return Response.json({ error: relayed.error }, { status: relayed.status });
    }

    if (needsApprove) {
      return Response.json({ ok: true, more: true, approved: true });
    }

    const txHash = (relayed.tx.txHash ?? relayed.tx.id) as `0x${string}`;
    let depositId: string | null = null;
    try {
      const receipt = await client.getTransactionReceipt({ hash: txHash });
      const logs = parseEventLogs({
        abi: STOCK_HANDLE_ESCROW_ABI,
        eventName: "Deposited",
        logs: receipt.logs,
      });
      const match = logs.find(
        (l) => l.address.toLowerCase() === BASE_STOCK_ESCROW_ADDRESS.toLowerCase(),
      );
      if (match) depositId = match.args.id.toString();
    } catch {
      // Handled gracefully below with warning
    }

    const uiShares = rawUnitsToUiShares(rawUnits, stock.decimals, multiplierToWad(stock.multiplier));
    let warning: string | undefined;
    if (depositId) {
      try {
        await recordStockEscrowDeposit({
          escrowAddress: BASE_STOCK_ESCROW_ADDRESS,
          depositId,
          tokenAddress: stock.contractAddress,
          tokenSymbol: stock.symbol,
          provider,
          handle: cleanHandle,
          depositorAddress: from,
          rawAmount: rawUnits.toString(),
          uiShares,
          txHash,
        });
      } catch {
        warning = `Stock deposited in escrow (#${depositId}), but indexing failed. Do not resend — keep tx ${txHash}.`;
      }
    } else {
      warning = `Stock deposited in escrow on ${BASE_LABEL}, but deposit ID could not be read. Keep tx ${txHash}.`;
    }

    return Response.json({
      ok: true,
      escrowed: true,
      depositId,
      txHash,
      explorerUrl: `${BASE.explorerUrl}/tx/${txHash}`,
      warning,
    });
  }

  if (await userMustSign(user.circle_wallet_id)) {
    return Response.json({ error: "Sign this Base stock escrow in your wallet prompt." }, { status: 409 });
  }

  return Response.json({ error: "Use the wallet signing flow to escrow stocks on Base." }, { status: 400 });
}

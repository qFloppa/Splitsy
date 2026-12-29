import { encodeFunctionData, getAddress, isAddress, parseAbi } from "viem";
import { BASE, BASE_LABEL } from "@/lib/base-chain";
import { findVerifiedStock, getTokenizedStocksCatalog } from "@/lib/base-stocks";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FAUCET_ABI = parseAbi(["function faucet()"]);

/**
 * Testnet-only faucet endpoint: mints 10 test B20 shares to the signed-in
 * user's wallet (or connected browser wallet) on Base Sepolia by calling
 * `TestB20Stock.faucet()` from the server's `escrow-releaser` wallet? No —
 * `faucet()` mints to `msg.sender`, so we use `mint(to, 10e8)` from
 * `DEPLOYER_PRIVATE_KEY` if set, OR return unsigned calldata for the user to
 * call `faucet()` directly.
 *
 * Refuses Base Mainnet (8453) unconditionally.
 */
export async function POST(request: Request) {
  if (BASE.network !== "testnet") {
    return Response.json({ error: "Test stock faucet is only available on Base Sepolia." }, { status: 404 });
  }

  const allowed = await checkResolveIpLimit(callerIp(request));
  if (!allowed) {
    return Response.json({ error: "Too many faucet requests — wait a moment." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    tokenAddress?: unknown;
    to?: unknown;
  } | null;

  const user = await getSessionUser().catch(() => null);
  const toInput =
    typeof body?.to === "string" && isAddress(body.to.trim())
      ? body.to.trim()
      : user?.wallet_address ?? "";
  const tokenInput = typeof body?.tokenAddress === "string" ? body.tokenAddress.trim() : "";

  if (!isAddress(toInput) || !isAddress(tokenInput)) {
    return Response.json({ error: "Select a valid test stock and connect a wallet." }, { status: 400 });
  }

  const { byAddress } = await getTokenizedStocksCatalog();
  const stock = findVerifiedStock(tokenInput, byAddress);
  if (!stock || !stock.isTestnetMock) {
    return Response.json(
      { error: "Faucet is only available for Base Sepolia test stocks configured in NEXT_PUBLIC_BASE_TEST_STOCKS." },
      { status: 400 },
    );
  }

  const recipient = getAddress(toInput);
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY?.trim() ?? "";

  if (!/^0x[0-9a-fA-F]{64}$/.test(deployerKey)) {
    // Fallback: return `faucet()` calldata so a browser wallet can self-mint.
    return Response.json(
      {
        error: `Server faucet key not configured. Call faucet() directly or run: npm run mint:base:test-stock -- ${recipient} ${stock.symbol} 10`,
        faucetCalldata: encodeFunctionData({ abi: FAUCET_ABI, functionName: "faucet" }),
      },
      { status: 503 },
    );
  }

  try {
    const { createWalletClient, http, parseUnits } = await import("viem");
    const { privateKeyToAccount } = await import("viem/accounts");
    const { getBasePublicClient } = await import("@/lib/base-stocks");

    const account = privateKeyToAccount(deployerKey as `0x${string}`);
    const walletClient = createWalletClient({
      account,
      chain: BASE.chain,
      transport: http(BASE.rpcUrl),
    });

    const hash = await walletClient.writeContract({
      address: stock.contractAddress,
      abi: parseAbi(["function mint(address to, uint256 rawAmount)"]),
      functionName: "mint",
      args: [recipient, parseUnits("10", 8)],
    });

    await getBasePublicClient().waitForTransactionReceipt({ hash, timeout: 15_000 });

    return Response.json({
      ok: true,
      symbol: stock.symbol,
      amount: "10",
      txHash: hash,
      explorerUrl: `${BASE.explorerUrl}/tx/${hash}`,
    });
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error
            ? err.message.replace(/\nURL: \S+/g, "")
            : `Could not mint test ${stock.symbol} on ${BASE_LABEL}.`,
      },
      { status: 502 },
    );
  }
}

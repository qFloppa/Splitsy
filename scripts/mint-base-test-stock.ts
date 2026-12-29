import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseUnits,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { parseTestnetStocksEnv } from "../lib/base-stocks.ts";

// Mint Base Sepolia TestB20Stock shares to any Splitsy user wallet.
//
// Usage:
//   npm run mint:base:test-stock -- 0xRecipientAddress [TSLAc|AAPLc|NVDAc|all] [amount]
// Example:
//   npm run mint:base:test-stock -- 0xYourPrivyWallet all 20
const args = process.argv.slice(2).filter((a) => a !== "--");
const recipientArg = args[0]?.trim() ?? "";
const symbolArg = (args[1]?.trim() || "all").toLowerCase();
const amountArg = args[2]?.trim() || "20";

if (!isAddress(recipientArg)) {
  throw new Error("Usage: npm run mint:base:test-stock -- <0xRecipient> [TSLAc|AAPLc|NVDAc|all] [amount]");
}

const stocks = parseTestnetStocksEnv(process.env.NEXT_PUBLIC_BASE_TEST_STOCKS);
if (stocks.length === 0) {
  throw new Error("NEXT_PUBLIC_BASE_TEST_STOCKS is not set. Run `npm run deploy:base:test-stocks` first.");
}

const targets =
  symbolArg === "all"
    ? stocks
    : stocks.filter(
        (s) => s.symbol.toLowerCase() === symbolArg || s.underlyingTicker.toLowerCase() === symbolArg,
      );

if (targets.length === 0) {
  throw new Error(`No test stock matching "${symbolArg}". Configured: ${stocks.map((s) => s.symbol).join(", ")}`);
}

const rawKey = process.env.DEPLOYER_PRIVATE_KEY?.trim() ?? "";
const normalizedKey = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
  throw new Error("DEPLOYER_PRIVATE_KEY is missing or invalid in .env.local.");
}

const rpcUrl = process.env.BASE_RPC_URL?.trim() || baseSepolia.rpcUrls.default.http[0];
const transport = http(rpcUrl);
const publicClient = createPublicClient({ chain: baseSepolia, transport });
const chainId = await publicClient.getChainId();
if (chainId === 8453 || chainId !== baseSepolia.id) {
  throw new Error(`Refusing to mint test stocks on chain ${chainId}. Expected Base Sepolia (${baseSepolia.id}).`);
}

const account = privateKeyToAccount(normalizedKey as `0x${string}`);
const walletClient = createWalletClient({ account, chain: baseSepolia, transport });
const mintAbi = parseAbi(["function mint(address to, uint256 rawAmount)"]);

const recipient = getAddress(recipientArg);
const rawUnits = parseUnits(amountArg, 8);

for (const stock of targets) {
  const hash = await walletClient.writeContract({
    address: stock.contractAddress,
    abi: mintAbi,
    functionName: "mint",
    args: [recipient, rawUnits],
  });
  await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Minted ${amountArg} ${stock.symbol} (${stock.contractAddress}) -> ${recipient}  tx ${hash}`);
}

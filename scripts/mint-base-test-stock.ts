import { network } from "hardhat";
import { getAddress, isAddress, parseUnits } from "viem";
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

const { viem, networkName } = await network.create({ chainType: "op" });
const publicClient = await viem.getPublicClient();
const chainId = await publicClient.getChainId();
if (chainId === 8453 || networkName === "baseMainnet") {
  throw new Error("Refusing to mint test stocks on Base Mainnet (8453).");
}

const recipient = getAddress(recipientArg);
const rawUnits = parseUnits(amountArg, 8);

for (const stock of targets) {
  const token = await viem.getContractAt("TestB20Stock", stock.contractAddress);
  const hash = await token.write.mint([recipient, rawUnits]);
  await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Minted ${amountArg} ${stock.symbol} (${stock.contractAddress}) -> ${recipient}  tx ${hash}`);
}

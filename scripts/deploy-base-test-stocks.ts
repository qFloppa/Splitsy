import { network } from "hardhat";
import { getAddress, isAddress, parseUnits } from "viem";

// Deploys 3 realistic ERC-8056 / B20-compatible test stocks on Base Sepolia
// (`TSLAc`, `AAPLc`, `NVDAc`) so the entire Splitsy stock transfer +
// StockHandleEscrow flow can be tested end-to-end on testnet.
//
// Refuses Base Mainnet (chainId 8453) unconditionally.
const { viem, networkName } = await network.create({ chainType: "op" });
const publicClient = await viem.getPublicClient();
const chainId = await publicClient.getChainId();

if (chainId === 8453 || networkName === "baseMainnet") {
  throw new Error("Refusing to deploy TestB20Stock to Base Mainnet (8453). Use Base Sepolia only.");
}

const [deployer] = await viem.getWalletClients();
const recipientEnv = process.env.TEST_STOCK_RECIPIENT?.trim();
const initialRecipient =
  recipientEnv && isAddress(recipientEnv) ? getAddress(recipientEnv) : deployer.account.address;

const SPECS = [
  { name: "Tesla, Inc.", symbol: "TSLAc", multiplierWad: parseUnits("1", 18), mintShares: "25" },
  { name: "Apple Inc.", symbol: "AAPLc", multiplierWad: parseUnits("1.0042", 18), mintShares: "40" },
  { name: "NVIDIA Corporation", symbol: "NVDAc", multiplierWad: parseUnits("1", 18), mintShares: "60" },
] as const;

console.log(`Deploying TestB20Stock suite to ${networkName} (chain ${chainId})`);
console.log("Deployer:", deployer.account.address);
console.log("Initial mint recipient:", initialRecipient);
console.log("");

const entries: string[] = [];

for (const spec of SPECS) {
  const token = await viem.deployContract("TestB20Stock", [
    spec.name,
    spec.symbol,
    spec.multiplierWad,
  ]);
  const rawMint = parseUnits(spec.mintShares, 8);
  const hash = await token.write.mint([initialRecipient, rawMint]);
  await publicClient.waitForTransactionReceipt({ hash });

  console.log(`${spec.symbol.padEnd(6)} ${token.address}  (minted ${spec.mintShares} raw to ${initialRecipient})`);
  entries.push(`${spec.symbol}:${token.address}`);
}

console.log("");
console.log("Add this to .env.local and Vercel Preview:");
console.log(`NEXT_PUBLIC_BASE_TEST_STOCKS=${entries.join(",")}`);

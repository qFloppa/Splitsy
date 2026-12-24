import { network } from "hardhat";
import { privateKeyToAccount } from "viem/accounts";

const attester = process.env.ESCROW_ATTESTER_ADDRESS;
if (!attester || !/^0x[a-fA-F0-9]{40}$/.test(attester)) {
  throw new Error("Set ESCROW_ATTESTER_ADDRESS to the address whose key will sign releases.");
}

// Optional sanity check: if the private key is present in env, ensure it matches
// ESCROW_ATTESTER_ADDRESS so a mismatched key never bricks a deployment.
const attesterKey = process.env.ESCROW_ATTESTER_PRIVATE_KEY;
if (attesterKey && /^0x[0-9a-fA-F]{64}$/.test(attesterKey)) {
  const derived = privateKeyToAccount(attesterKey as `0x${string}`).address;
  if (derived.toLowerCase() !== attester.toLowerCase()) {
    throw new Error(
      `ESCROW_ATTESTER_PRIVATE_KEY derives ${derived}, which does not match ESCROW_ATTESTER_ADDRESS (${attester}).`,
    );
  }
}

const HOLD_WINDOW_SECONDS = BigInt(Number(process.env.STOCK_ESCROW_HOLD_WINDOW_SECONDS ?? 30 * 24 * 60 * 60));
const MAX_RELEASES_PER_DAY = BigInt(Number(process.env.STOCK_ESCROW_MAX_RELEASES_PER_DAY ?? 50));

if (HOLD_WINDOW_SECONDS < 86_400n) {
  throw new Error(`STOCK_ESCROW_HOLD_WINDOW_SECONDS (${HOLD_WINDOW_SECONDS}) must be at least 86400 (1 day).`);
}
if (MAX_RELEASES_PER_DAY < 1n) {
  throw new Error("STOCK_ESCROW_MAX_RELEASES_PER_DAY must be at least 1.");
}

const { viem, networkName } = await network.create({ chainType: "op" });
const [deployer] = await viem.getWalletClients();

console.log(`Deploying StockHandleEscrow to ${networkName}`);
console.log("Deployer:", deployer.account.address);
console.log("Attester:", attester);
console.log("Hold window:", `${HOLD_WINDOW_SECONDS}s (${Number(HOLD_WINDOW_SECONDS) / 86400} days)`);
console.log("Max releases/day:", MAX_RELEASES_PER_DAY.toString());

const escrow = await viem.deployContract("StockHandleEscrow", [
  attester as `0x${string}`,
  HOLD_WINDOW_SECONDS,
  MAX_RELEASES_PER_DAY,
]);

console.log("");
console.log("StockHandleEscrow deployed at:", escrow.address);
console.log(
  networkName === "baseMainnet"
    ? `Set NEXT_PUBLIC_BASE_STOCK_ESCROW_ADDRESS_MAINNET=${escrow.address}`
    : `Set NEXT_PUBLIC_BASE_STOCK_ESCROW_ADDRESS=${escrow.address}`,
);

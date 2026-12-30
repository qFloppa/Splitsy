// The enclave-enforced ceiling on the agent wallet, created in code so the cap
// is reviewable here rather than remembered from a dashboard session.
//
// WHY THE AGENT AND NOTHING ELSE: it is the one wallet this server spends from
// with no user in the loop. Every other wallet signs on a request somebody just
// made. In funded money mode lib/autopay.ts's decideAutopay is the ONLY thing
// between the agent and its balance, and that is our own code — this policy is
// evaluated inside Privy's enclave instead, so a bug or compromised server
// cannot sign a payment over the cap, send native USDC, approve an attacker's
// spender, or call an arbitrary contract.
//
// eth_signTransaction, NOT eth_sendTransaction. Privy will not broadcast on Arc
// (scripts/privy-setup.ts explains why), so this stack signs and broadcasts
// itself and never calls sendTransaction. A rule written against
// eth_sendTransaction would never fire and the cap would silently be
// decideAutopay again — passing every test by allowing everything.
//
// DENY-BY-DEFAULT, and DENY beats ALLOW (see lib/privy-policy.ts):
//   - Native `value > 0` is explicitly DENIED (Arc's native gas token is USDC).
//   - `USDC.transfer` and `payDebtFor` above `capUsdc` are explicitly DENIED.
//   - ALLOW rules are pinned to exact contract addresses (`BillSplitRegistry`,
//     `ARC_USDC` with `approve.spender` pinned to `BillSplitRegistry` or
//     `AgenticCommerce`, plus optional `AgenticCommerce` and `ERC-8004` when
//     configured). There is no catch-all ALLOW rule.
//
// Note: Privy's rolling daily Aggregation limit is not yet exposed by
// @privy-io/node 0.34.0 — once available (or via Privy dashboard / raw REST),
// attach a rolling 24h spend aggregation to this policy for mainnet.
//
// Each run creates a NEW policy; nothing here edits or deletes an old one.
//
// ONE POLICY PER NETWORK: the chain id and contract addresses come from
// NEXT_PUBLIC_ARC_NETWORK (lib/arc-chain.ts).
//
// Run: npm run privy:policy           (the default cap, testnet)
//      npm run privy:policy -- 10     (10 USDC per transaction)
//      NEXT_PUBLIC_ARC_NETWORK=mainnet npm run privy:policy -- 25
// A variable set on the command line wins over --env-file, so the last form needs
// no edit to .env.local.
// Then paste the printed id into .env.local as PRIVY_AGENT_POLICY_ID.
import { PrivyClient } from "@privy-io/node";
import { ARC } from "../lib/arc-chain.ts";
import { REGISTRY_ADDRESS } from "../lib/arc-read.ts";
import { IDENTITY_REGISTRY } from "../lib/erc8004.ts";
import { AGENTIC_COMMERCE_ADDRESS } from "../lib/erc8183.ts";
import { buildAgentPolicy } from "../lib/privy-policy.ts";
import { ARC_USDC } from "../lib/x402/constants.ts";

const appId = process.env.PRIVY_APP_ID ?? "";
const appSecret = process.env.PRIVY_APP_SECRET ?? "";
if (!appId || !appSecret) {
  throw new Error("Set PRIVY_APP_ID and PRIVY_APP_SECRET in .env.local");
}

// One person's share of one bill is what this has to clear, so the default is a
// bill and not a budget. The user's own per-bill cap is usually far lower; this
// is the ceiling their settings panel cannot raise.
const DEFAULT_CAP_USDC = "25";

const [capArg] = process.argv.slice(2);
const capUsdc = capArg ?? DEFAULT_CAP_USDC;

const spec = buildAgentPolicy({
  network: ARC.network,
  chainId: ARC.chainId,
  capUsdc,
  usdcAddress: ARC_USDC,
  registryAddress: REGISTRY_ADDRESS,
  agenticCommerceAddress: AGENTIC_COMMERCE_ADDRESS,
  identityRegistryAddress: IDENTITY_REGISTRY,
});

const privy = new PrivyClient({ appId, appSecret });

const policy = await privy.policies().create({
  chain_type: spec.chain_type,
  version: spec.version,
  name: spec.name,
  rules: spec.rules as Parameters<ReturnType<PrivyClient["policies"]>["create"]>[0]["rules"],
});

console.log(`network     ${ARC.network} (chain ${ARC.chainId})`);
console.log(`policy      ${policy.id}`);
console.log(`cap         ${capUsdc} USDC per transaction (${spec.capHex} base units)`);
console.log(`registry    ${REGISTRY_ADDRESS}`);
for (const rule of policy.rules) {
  console.log(`rule        ${rule.action.padEnd(5)} ${rule.method}  ${rule.name}`);
}
// Named per network, because the generic advice is wrong half the time: a mainnet
// policy in a local .env.local pins every agent wallet this machine mints to chain
// 5042, and they then refuse to sign on testnet — the same failure as a testnet
// policy on mainnet, pointing the other way.
console.log(`\nPaste this into ${ARC.network === "mainnet" ? "Vercel → Production" : ".env.local"}:`);
console.log(`  PRIVY_AGENT_POLICY_ID=${policy.id}`);
console.log("\nIt is attached at wallet creation, so agent wallets that already exist carry no policy.");
console.log("Tip: add a rolling 24h Aggregation cap to this policy in the Privy dashboard before mainnet launch.");

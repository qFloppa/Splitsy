import test from "node:test";
import assert from "node:assert/strict";
import { CHAIN_CONFIGS, GATEWAY_DOMAINS } from "@circle-fin/x402-batching/client";
import { ARC_LABEL, ARC_PROFILES, MONEY_NOTE, USDC_LABEL, forArcNetwork, resolveArcProfile } from "./arc-chain.ts";

// The whole point of the module. Every one of these used to be a separate
// `process.env.ARC_TESTNET_* ?? "<a testnet value>"` at 24 call sites, so a
// mainnet deployment that missed one variable read testnet and rendered it as
// real money.
test("an unset network is testnet, never mainnet", () => {
  assert.equal(resolveArcProfile(undefined).network, "testnet");
  assert.equal(resolveArcProfile("").network, "testnet");
});

// Exact match, failing toward testnet — the same rule as walletProviderName().
// A capitalised or misspelled value in a new environment must land on the chain
// where being wrong is free.
test("only the exact string mainnet selects mainnet", () => {
  assert.equal(resolveArcProfile("mainnet").network, "mainnet");
  assert.equal(resolveArcProfile("Mainnet").network, "testnet");
  assert.equal(resolveArcProfile("MAINNET").network, "testnet");
  assert.equal(resolveArcProfile("mainet").network, "testnet");
  assert.equal(resolveArcProfile("main").network, "testnet");
});

test("each profile carries the chain id its name implies", () => {
  assert.equal(resolveArcProfile("mainnet").chainId, 5042);
  assert.equal(resolveArcProfile("testnet").chainId, 5042002);
  assert.equal(resolveArcProfile("mainnet").chain.id, 5042);
  assert.equal(resolveArcProfile("testnet").chain.id, 5042002);
});

// The CAIP-2 string is handed to Privy and to x402, which both reject a
// transaction whose chain does not match. Deriving it by hand at a call site is
// how it drifts from the chain it claims to name.
test("the CAIP-2 string always agrees with the chain id", () => {
  for (const profile of Object.values(ARC_PROFILES)) {
    assert.equal(profile.caip2, `eip155:${profile.chainId}`);
  }
});

// The trap this module exists to close. USDC happens to share an address across
// both networks, so a migration that checks only USDC concludes "Arc addresses
// are the same everywhere" and is then wrong about Gateway — which moves money.
test("USDC shares an address across networks but Gateway does not", () => {
  assert.equal(ARC_PROFILES.mainnet.usdcAddress, ARC_PROFILES.testnet.usdcAddress);
  assert.notEqual(ARC_PROFILES.mainnet.gatewayWallet, ARC_PROFILES.testnet.gatewayWallet);
  assert.notEqual(ARC_PROFILES.mainnet.gatewayMinter, ARC_PROFILES.testnet.gatewayMinter);
  assert.notEqual(ARC_PROFILES.mainnet.gatewayApiUrl, ARC_PROFILES.testnet.gatewayApiUrl);
});

// Circle spells the same network two different ways across two SDKs, and both
// spellings are wire values whose wrong answer is silent rather than loud: a
// mainnet deployment naming "ARC-TESTNET" moves a user's money on the wrong
// chain, and one naming "arcTestnet" batches real nanopayments onto testnet.
// So assert they never cross, not merely that each profile has them.
test("each profile names itself the same way in both Circle SDKs", () => {
  assert.equal(ARC_PROFILES.mainnet.dcwBlockchain, "ARC");
  assert.equal(ARC_PROFILES.mainnet.x402Chain, "arc");
  assert.equal(ARC_PROFILES.testnet.dcwBlockchain, "ARC-TESTNET");
  assert.equal(ARC_PROFILES.testnet.x402Chain, "arcTestnet");

  for (const profile of Object.values(ARC_PROFILES)) {
    const isTestnet = profile.network === "testnet";
    assert.equal(profile.dcwBlockchain.endsWith("-TESTNET"), isTestnet);
    assert.equal(profile.x402Chain.endsWith("Testnet"), isTestnet);
  }
});

// The claim the x402 half of mainnet rests on. `x402Chain` is a key into the
// SDK's own registry, so a wrong or dropped one does not fail the build — it
// throws inside the GatewayClient constructor on the first nanopayment. Arc
// mainnet only arrived in @circle-fin/x402-batching 3.5.0, so this also fails
// loudly if that dependency is ever rolled back under us.
//
// Checking the addresses rather than just the key's existence makes this a
// second source for the Gateway pair above: they are money-moving contracts we
// hardcode, and Circle ships its own copy of the same values.
test("the x402 SDK knows each profile's chain, at the addresses we claim", () => {
  for (const profile of Object.values(ARC_PROFILES)) {
    const config = CHAIN_CONFIGS[profile.x402Chain];
    assert.ok(config, `@circle-fin/x402-batching has no chain "${profile.x402Chain}"`);
    assert.equal(config.chain.id, profile.chainId);
    assert.equal(config.gatewayWallet.toLowerCase(), profile.gatewayWallet.toLowerCase());
    assert.equal(config.gatewayMinter.toLowerCase(), profile.gatewayMinter.toLowerCase());
    const usdc = config.tokens.USDC;
    assert.ok(usdc, `No USDC configured on ${profile.x402Chain}`);
    assert.equal(usdc.address.toLowerCase(), profile.usdcAddress.toLowerCase());
    assert.equal(usdc.decimals, 6);
    // Arc is domain 26 on both networks — the one value that does not vary.
    assert.equal(GATEWAY_DOMAINS[profile.x402Chain], 26);
  }
});

test("mainnet carries the addresses verified on chain 2026-09-16", () => {
  const mainnet = ARC_PROFILES.mainnet;
  assert.equal(mainnet.rpcUrl, "https://rpc.mainnet.arc.io");
  assert.equal(mainnet.explorerUrl, "https://explorer.arc.io");
  assert.equal(mainnet.usdcAddress, "0x3600000000000000000000000000000000000000");
  assert.equal(mainnet.gatewayWallet, "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE");
  assert.equal(mainnet.gatewayMinter, "0x2222222d7164433c4C09B0b0D809a9b52C04C205");
  assert.equal(mainnet.gatewayApiUrl, "https://gateway-api.circle.com/v1");
});

// The public endpoints rate-limit: -32011 'request limit reached' surfaces as a
// failed contract READ, so it reads as a broken call rather than a quota
// (lib/x402/constants.ts:16-21). A keyed URL is per-deployment, so it overrides
// the RPC and nothing else.
test("an RPC override replaces the endpoint and leaves every other value alone", () => {
  const overridden = resolveArcProfile("mainnet", "https://arc-mainnet.g.alchemy.com/v2/key");
  const base = ARC_PROFILES.mainnet;

  assert.equal(overridden.rpcUrl, "https://arc-mainnet.g.alchemy.com/v2/key");
  assert.equal(overridden.chainId, base.chainId);
  assert.equal(overridden.explorerUrl, base.explorerUrl);
  assert.equal(overridden.gatewayWallet, base.gatewayWallet);
});

test("an empty override is ignored rather than blanking the endpoint", () => {
  assert.equal(resolveArcProfile("mainnet", "").rpcUrl, ARC_PROFILES.mainnet.rpcUrl);
  assert.equal(resolveArcProfile("mainnet", undefined).rpcUrl, ARC_PROFILES.mainnet.rpcUrl);
});

// A viem client built with a bare http() transport reads the URL off the CHAIN
// object (chain.rpcUrls.default.http[0]), not the profile's rpcUrl — and
// wallets add chains to the browser by the same list. If the resolved chain
// keeps its table URL while the profile carries an override, every such client
// silently bypasses the override: exactly how an app configured for a keyed RPC
// still hit the retired public endpoint from the IOU tab (the browser's
// "Failed to fetch" on rpc.testnet.arc.network, which Arc now 403s). The chain
// the profile hands out must agree with the endpoint the profile names.
test("the resolved chain's first RPC url is the profile's rpcUrl, override or not", () => {
  for (const [network, override] of [
    ["mainnet", undefined],
    ["testnet", undefined],
    ["mainnet", "https://arc-mainnet.g.alchemy.com/v2/key"],
    ["testnet", "https://arc-testnet.g.alchemy.com/v2/key"],
  ] as const) {
    const profile = resolveArcProfile(network, override);
    assert.equal(profile.chain.rpcUrls.default.http[0], profile.rpcUrl, network);
  }
});

// The public testnet endpoint Arc retired 2026-10-08: rpc.testnet.arc.network
// now answers 403, its replacement is rpc.testnet.arc.io. A stale default here
// resurfaces as "Failed to fetch" in every browser that was built without an
// RPC override.
test("the default testnet RPC is the live endpoint, not the retired one", () => {
  assert.equal(ARC_PROFILES.testnet.rpcUrl, "https://rpc.testnet.arc.io");
  assert.notEqual(ARC_PROFILES.testnet.rpcUrl, "https://rpc.testnet.arc.network");
});

// Mutating a returned profile must not poison the next caller — these are
// module-level singletons read by ~20 modules.
test("a returned profile does not alias the shared table", () => {
  const first = resolveArcProfile("mainnet", "https://one.example");
  const second = resolveArcProfile("mainnet");

  assert.equal(second.rpcUrl, ARC_PROFILES.mainnet.rpcUrl);
  assert.notEqual(first.rpcUrl, second.rpcUrl);
});

// The rule that makes "one variable flips the deployment" true: BOTH networks'
// values can be configured at once, and the switch picks. The existing
// unsuffixed variable is the testnet slot, so a testnet deployment needs nothing
// renamed; a `_MAINNET` twin is added beside it.
test("forArcNetwork picks the slot for the selected network", () => {
  // Unset switch, so this process is testnet — the state of a clean checkout.
  assert.equal(forArcNetwork("main-value", "test-value"), "test-value");
});

// The direction that matters. A mainnet deployment missing an address must get
// nothing — which every consumer reads as the zero address and refuses on —
// never the testnet address, which on chain 5042 is an address with no code.
test("a mainnet deployment never falls back to the testnet slot", async () => {
  process.env.NEXT_PUBLIC_ARC_NETWORK = "mainnet";
  try {
    const fresh = "./arc-chain.ts?mainnet-selected";
    const reloaded = await import(fresh);
    assert.equal(reloaded.ARC.network, "mainnet");
    assert.equal(reloaded.forArcNetwork("main-value", "test-value"), "main-value");
    assert.equal(reloaded.forArcNetwork(undefined, "test-value"), undefined);
  } finally {
    delete process.env.NEXT_PUBLIC_ARC_NETWORK;
  }
});

// THE WORDS FOLLOW THE SWITCH, which is what ~90 hand-typed "Arc Testnet" and
// "test USDC" strings across app/ and components/ did not do before these three
// constants replaced them. Pinned in both directions because each one is wrong in
// a different way: "Arc Testnet" on a live network understates the risk, and
// "no real funds" there is an outright false reassurance printed under every
// route on the site.
test("the network's name and the money's status follow the switch", async () => {
  assert.equal(ARC_LABEL, "Arc Testnet");
  assert.equal(USDC_LABEL, "test USDC");
  assert.equal(MONEY_NOTE, "no real funds");

  process.env.NEXT_PUBLIC_ARC_NETWORK = "mainnet";
  try {
    // Through a variable, like the test above: an inline specifier makes tsc try
    // to resolve the cache-busting query as a real module path.
    const fresh = "./arc-chain.ts?mainnet-labels";
    const reloaded = await import(fresh);
    assert.equal(reloaded.ARC_LABEL, "Arc");
    assert.equal(reloaded.USDC_LABEL, "USDC");
    assert.equal(reloaded.MONEY_NOTE, "real USDC");
    // The one phrase that must never survive the flip, wherever it is assembled.
    assert.ok(
      ![reloaded.ARC_LABEL, reloaded.USDC_LABEL, reloaded.MONEY_NOTE].some((label) =>
        /testnet|no real funds/i.test(label),
      ),
      "a mainnet build must print no testnet wording",
    );
  } finally {
    delete process.env.NEXT_PUBLIC_ARC_NETWORK;
  }
});

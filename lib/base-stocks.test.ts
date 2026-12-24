import test from "node:test";
import assert from "node:assert/strict";
import { resolveBaseNetwork, resolveBaseProfile } from "./base-chain.ts";
import {
  deriveUnderlyingTicker,
  findVerifiedStock,
  multiplierToWad,
  normalizeApiStock,
  rawUnitsToUiShares,
  sanitizeStockIconUrl,
  uiSharesToRawUnits,
  WAD,
} from "./base-stocks.ts";

test("resolveBaseNetwork defaults safely to testnet and respects explicit overrides", () => {
  assert.equal(resolveBaseNetwork(undefined, undefined), "testnet");
  assert.equal(resolveBaseNetwork(undefined, "testnet"), "testnet");
  assert.equal(resolveBaseNetwork(undefined, "mainnet"), "mainnet");
  assert.equal(resolveBaseNetwork("mainnet", "testnet"), "mainnet");
  assert.equal(resolveBaseNetwork("testnet", "mainnet"), "testnet");
  assert.equal(resolveBaseNetwork("MAINNET", undefined), "testnet"); // exact match only
});

test("resolveBaseProfile returns distinct Base mainnet and Base Sepolia profiles", () => {
  const mainnet = resolveBaseProfile("mainnet");
  const testnet = resolveBaseProfile("testnet");

  assert.equal(mainnet.chainId, 8453);
  assert.equal(mainnet.caip2, "eip155:8453");
  assert.equal(testnet.chainId, 84532);
  assert.equal(testnet.caip2, "eip155:84532");

  const custom = resolveBaseProfile("mainnet", "https://base-rpc.example.com");
  assert.equal(custom.rpcUrl, "https://base-rpc.example.com");
  assert.equal(custom.chain.rpcUrls.default.http[0], "https://base-rpc.example.com");
});

test("sanitizeStockIconUrl allows only Coinbase HTTPS hosts and rejects untrusted URLs", () => {
  assert.equal(
    sanitizeStockIconUrl("https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png"),
    "https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png",
  );
  assert.equal(
    sanitizeStockIconUrl("https://metadata.coinbase.com/equity_icons/abc.png"),
    "https://metadata.coinbase.com/equity_icons/abc.png",
  );
  assert.equal(sanitizeStockIconUrl("http://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png"), null);
  assert.equal(sanitizeStockIconUrl("https://evil.example.com/logo.png"), null);
  assert.equal(sanitizeStockIconUrl("javascript:alert(1)"), null);
});

test("deriveUnderlyingTicker strips trailing lowercase c cleanly", () => {
  assert.equal(deriveUnderlyingTicker("TSLAc"), "TSLA");
  assert.equal(deriveUnderlyingTicker("BRK.Bc"), "BRK.B");
  assert.equal(deriveUnderlyingTicker("USDC"), "USDC");
});

test("uiSharesToRawUnits and rawUnitsToUiShares preserve exact BigInt precision across multipliers", () => {
  // 1.0x multiplier, 8 decimals
  assert.equal(uiSharesToRawUnits("1.5", 8, WAD), 150_000_000n);
  assert.equal(rawUnitsToUiShares(150_000_000n, 8, WAD), "1.5");

  // 2.0x multiplier (e.g. after 2:1 forward stock split): 2 UI shares = 1 raw B20 token
  const mult2x = multiplierToWad(2);
  assert.equal(uiSharesToRawUnits("2", 8, mult2x), 100_000_000n);
  assert.equal(rawUnitsToUiShares(100_000_000n, 8, mult2x), "2");

  // Reject invalid / zero / negative inputs
  assert.throws(() => uiSharesToRawUnits("0", 8, WAD));
  assert.throws(() => uiSharesToRawUnits("-1", 8, WAD));
  assert.throws(() => uiSharesToRawUnits("1e5", 8, WAD));

  // Clamps 1-wei rounding overshoot when maxRawBalance is provided
  assert.equal(uiSharesToRawUnits("1.00000001", 8, WAD, 100_000_000n), 100_000_000n);
});

test("normalizeApiStock validates contract address, paused features, and allowlist lookup", () => {
  const valid = normalizeApiStock({
    contract_address: "0xb2000000000000000000001e800a7f5189430cd0",
    symbol: "TSLAc",
    name: "Tesla, Inc.",
    decimals: 8,
    multiplier: 1.0025,
    nav_price: 250.5,
    paused_features: ["TRANSFER"],
    icon_url: "https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png",
  });

  assert.ok(valid);
  assert.equal(valid.contractAddress, "0xb2000000000000000000001e800a7f5189430cD0");
  assert.equal(valid.underlyingTicker, "TSLA");
  assert.equal(valid.transferPaused, true);

  // Invalid address rejected
  assert.equal(
    normalizeApiStock({
      contract_address: "not-an-address",
      symbol: "BADc",
      name: "Bad Token",
    }),
    null,
  );

  // Address-first allowlist check
  const map = new Map([[valid.contractAddress.toLowerCase(), valid]]);
  assert.ok(findVerifiedStock("0xb2000000000000000000001e800a7f5189430cd0", map));
  assert.equal(findVerifiedStock("0x0000000000000000000000000000000000000001", map), null);
});

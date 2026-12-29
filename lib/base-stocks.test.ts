import test from "node:test";
import assert from "node:assert/strict";
import { resolveBaseNetwork, resolveBaseProfile } from "./base-chain.ts";
import {
  encodeStockDeposit,
  encodeStockReclaim,
  encodeStockRelease,
  handleHash,
  stockReleaseDomain,
} from "./stock-escrow.ts";
import {
  deriveUnderlyingTicker,
  findVerifiedStock,
  multiplierToWad,
  normalizeApiStock,
  parseTestnetStocksEnv,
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

test("stock-escrow encodes deposit/release/reclaim and separates EIP-712 domain from Arc HandleEscrow", () => {
  const token = "0xb2000000000000000000001e800a7f5189430cD0" as const;
  const escrow = "0x1111111111111111111111111111111111111111" as const;
  const recipient = "0x2222222222222222222222222222222222222222" as const;
  const h = handleHash("x", "@Alice");

  assert.equal(h, handleHash("x", "alice"));
  assert.ok(encodeStockDeposit(token, h, 150_000_000n).startsWith("0x"));
  assert.ok(encodeStockReclaim(1n).startsWith("0x"));
  assert.ok(encodeStockRelease(1n, recipient, 1_900_000_000n, `0x${"11".repeat(65)}`).startsWith("0x"));

  const domain = stockReleaseDomain(8453, escrow);
  assert.equal(domain.name, "Splitsy StockHandleEscrow");
  assert.equal(domain.chainId, 8453);
  assert.equal(domain.verifyingContract, escrow);
});

test("parseTestnetStocksEnv parses valid Base Sepolia test stocks and ignores malformed entries", () => {
  const parsed = parseTestnetStocksEnv(
    "TSLAc:0x1111111111111111111111111111111111111111, AAPLc:0x2222222222222222222222222222222222222222, BAD:notanaddr, TSLAc:0x1111111111111111111111111111111111111111",
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].symbol, "TSLAc");
  assert.equal(parsed[0].underlyingTicker, "TSLA");
  assert.equal(parsed[0].isTestnetMock, true);
  assert.equal(parsed[1].symbol, "AAPLc");
  assert.equal(parsed[1].multiplier, 1.0042);
  assert.deepEqual(parseTestnetStocksEnv(undefined), []);
});

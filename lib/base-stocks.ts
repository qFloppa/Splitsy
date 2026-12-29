// Coinbase Tokenized Stocks (B20 / ERC-8056) on Base — catalog, onchain reads,
// exact BigInt share <-> raw-unit math, and transfer preflight validation.
//
// Key B20 invariants enforced here (see docs.base.org/specifications/b20/tokenized-stocks):
//   1. Address-first indexing: every stock is identified by checksummed contract_address,
//      never by ticker/symbol (which are mutable onchain).
//   2. Non-rebasing + UI multipliers: raw ERC-20 units (`balanceOf`, `transfer`) never
//      change on splits/dividends. Display uses `balanceOfUI` / `uiMultiplier` (WAD 1e18).
//   3. Strict allowlist: transfer preparation only accepts verified contract addresses
//      present in the official Coinbase Tokenized Stocks API catalog.
//   4. Compliance & pauses: B20 `approve()` is not policy-gated, and `transfer()` can
//      revert on policy restrictions or feature pauses. Always simulate `transfer()`
//      onchain before asking the user to sign.
import {
  createPublicClient,
  formatUnits,
  getAddress,
  http,
  isAddress,
  parseAbiItem,
  parseUnits,
  type PublicClient,
} from "viem";
import { BASE } from "./base-chain.ts";

export const COINBASE_STOCKS_API_URL = "https://api.coinbase.com/v1/tokenized-stocks";
export const WAD = 10n ** 18n;

// Minimal B20 / ERC-8056 ABI for balances, multipliers, and transfers.
export const B20_STOCK_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "balanceOfUI",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "uiMultiplier",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export type TokenizedStockRecord = {
  contractAddress: `0x${string}`;
  symbol: string;
  /** Underlying ticker without the trailing lowercase "c" (e.g. "TSLAc" -> "TSLA"). */
  underlyingTicker: string;
  name: string;
  decimals: number;
  iconUrl: string | null;
  multiplier: number;
  navPrice: number | null;
  navPriceUpdatedAt: string | null;
  totalSupply: number | null;
  isin: string | null;
  adgmIsin: string | null;
  instrumentType: string | null;
  pausedFeatures: string[];
  transferPaused: boolean;
  description: string | null;
  /** True only for Base Sepolia TestB20Stock contracts (never set on mainnet). */
  isTestnetMock?: boolean;
};

// Default metadata for Base Sepolia test stocks when Coinbase's mainnet catalog
// doesn't carry a matching symbol (or is unreachable). When a symbol DOES match
// Coinbase's catalog (TSLAc, AAPLc, NVDAc, etc.), we borrow its real company
// name, official logo URL, and live NAV reference price so testnet mirrors prod.
const TEST_STOCK_DEFAULTS: Record<string, { name: string; navPrice: number; multiplier: number }> = {
  TSLAc: { name: "Tesla, Inc.", navPrice: 250, multiplier: 1 },
  AAPLc: { name: "Apple Inc.", navPrice: 230, multiplier: 1.0042 },
  NVDAc: { name: "NVIDIA Corporation", navPrice: 135, multiplier: 1 },
};

/**
 * Parse `NEXT_PUBLIC_BASE_TEST_STOCKS` (`SYMBOL:0xAddress,SYMBOL2:0xAddress`).
 * Pure and testable — ignored unconditionally on Base Mainnet (8453).
 */
export function parseTestnetStocksEnv(raw: string | undefined): TokenizedStockRecord[] {
  if (!raw?.trim()) return [];
  const seen = new Set<string>();
  const out: TokenizedStockRecord[] = [];

  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const symbol = trimmed.slice(0, colon).trim();
    const addr = trimmed.slice(colon + 1).trim();
    if (!symbol || !isAddress(addr)) continue;
    const checksummed = getAddress(addr);
    const key = checksummed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const defaults = TEST_STOCK_DEFAULTS[symbol];
    out.push({
      contractAddress: checksummed,
      symbol,
      underlyingTicker: deriveUnderlyingTicker(symbol),
      name: defaults?.name ?? `${deriveUnderlyingTicker(symbol)} (Base Sepolia Test)`,
      decimals: 8,
      iconUrl: `${COINBASE_STOCKS_API_URL}/images/${encodeURIComponent(symbol)}.png`,
      multiplier: defaults?.multiplier ?? 1,
      navPrice: defaults?.navPrice ?? 100,
      navPriceUpdatedAt: null,
      totalSupply: null,
      isin: null,
      adgmIsin: null,
      instrumentType: "common_stock",
      pausedFeatures: [],
      transferPaused: false,
      description: "Base Sepolia test B20 stock token (TestB20Stock).",
      isTestnetMock: true,
    });
  }

  return out;
}

export type StockHolding = {
  contractAddress: `0x${string}`;
  rawBalance: string;
  uiBalance: string;
  uiMultiplierWad: string;
  usdValue: number | null;
};

type RawApiToken = {
  contract_address?: unknown;
  symbol?: unknown;
  name?: unknown;
  decimals?: unknown;
  icon_url?: unknown;
  multiplier?: unknown;
  nav_price?: unknown;
  nav_price_updated_at?: unknown;
  total_supply?: unknown;
  isin?: unknown;
  adgm_isin?: unknown;
  underlying_instrument_type?: unknown;
  paused_features?: unknown;
  description?: unknown;
};

const ALLOWED_ICON_HOSTS = new Set(["api.coinbase.com", "metadata.coinbase.com"]);

/** Validate icon URLs strictly against Coinbase's canonical image hosts. */
export function sanitizeStockIconUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_ICON_HOSTS.has(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function deriveUnderlyingTicker(symbol: string): string {
  return symbol.endsWith("c") && symbol.length > 1 ? symbol.slice(0, -1) : symbol;
}

export function normalizeApiStock(raw: RawApiToken): TokenizedStockRecord | null {
  if (typeof raw.contract_address !== "string" || !isAddress(raw.contract_address)) return null;
  if (typeof raw.symbol !== "string" || !raw.symbol.trim()) return null;
  if (typeof raw.name !== "string" || !raw.name.trim()) return null;

  const decimals = typeof raw.decimals === "number" && Number.isInteger(raw.decimals) && raw.decimals >= 0 && raw.decimals <= 18
    ? raw.decimals
    : 8;

  const multiplierNum = typeof raw.multiplier === "number" && Number.isFinite(raw.multiplier) && raw.multiplier > 0
    ? raw.multiplier
    : 1;

  const navPriceNum =
    typeof raw.nav_price === "number" && Number.isFinite(raw.nav_price) && raw.nav_price > 0
      ? raw.nav_price
      : typeof raw.nav_price === "string" && Number.isFinite(Number(raw.nav_price)) && Number(raw.nav_price) > 0
        ? Number(raw.nav_price)
        : null;

  const totalSupplyNum =
    typeof raw.total_supply === "number" && Number.isFinite(raw.total_supply) && raw.total_supply >= 0
      ? raw.total_supply
      : null;

  const pausedFeatures = Array.isArray(raw.paused_features)
    ? raw.paused_features.filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];

  const transferPaused = pausedFeatures.some((f) => /transfer|all/i.test(f));
  const symbol = raw.symbol.trim();

  return {
    contractAddress: getAddress(raw.contract_address),
    symbol,
    underlyingTicker: deriveUnderlyingTicker(symbol),
    name: raw.name.trim(),
    decimals,
    iconUrl: sanitizeStockIconUrl(raw.icon_url) ?? `${COINBASE_STOCKS_API_URL}/images/${encodeURIComponent(symbol)}.png`,
    multiplier: multiplierNum,
    navPrice: navPriceNum,
    navPriceUpdatedAt: typeof raw.nav_price_updated_at === "string" ? raw.nav_price_updated_at : null,
    totalSupply: totalSupplyNum,
    isin: typeof raw.isin === "string" ? raw.isin : null,
    adgmIsin: typeof raw.adgm_isin === "string" ? raw.adgm_isin : null,
    instrumentType: typeof raw.underlying_instrument_type === "string" ? raw.underlying_instrument_type : null,
    pausedFeatures,
    transferPaused,
    description: typeof raw.description === "string" ? raw.description : null,
  };
}

// ── Exact BigInt B20 share <-> raw unit conversions ───────────────────────────

/** Convert a decimal multiplier (e.g. 1.0042) into an 18-decimal WAD bigint. */
export function multiplierToWad(multiplier: number): bigint {
  if (!Number.isFinite(multiplier) || multiplier <= 0) return WAD;
  return parseUnits(multiplier.toFixed(12), 18);
}

/**
 * Convert user-entered UI share quantity (e.g. "1.5" shares) into raw B20 token
 * units to pass into `ERC20.transfer(to, rawUnits)`.
 *
 * Uses pure BigInt arithmetic: raw = floor(uiScaled * WAD / multiplierWad).
 * Clamps safely if `maxRawBalance` is provided and rounding overshoots by 1 wei.
 */
export function uiSharesToRawUnits(
  sharesInput: string,
  decimals: number,
  multiplierWad: bigint = WAD,
  maxRawBalance?: bigint,
): bigint {
  const cleaned = sharesInput.trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    throw new Error("Enter a valid positive share quantity.");
  }
  if (multiplierWad <= 0n) {
    throw new Error("Invalid B20 multiplier.");
  }

  // Truncate extra fractional digits cleanly beyond token decimals.
  const [whole, frac = ""] = cleaned.split(".");
  const normalized = frac.length > decimals ? `${whole}.${frac.slice(0, decimals)}` : cleaned;
  const uiUnits = parseUnits(normalized, decimals);
  if (uiUnits <= 0n) {
    throw new Error("Amount must be greater than zero.");
  }

  let raw = (uiUnits * WAD) / multiplierWad;
  if (raw <= 0n) {
    throw new Error("Amount is smaller than 1 base unit of this stock.");
  }
  if (maxRawBalance !== undefined && raw > maxRawBalance && raw - maxRawBalance <= 2n) {
    raw = maxRawBalance;
  }
  return raw;
}

/** Convert raw B20 units to a human-readable UI share string using the WAD multiplier. */
export function rawUnitsToUiShares(
  rawUnits: bigint,
  decimals: number,
  multiplierWad: bigint = WAD,
): string {
  if (rawUnits <= 0n) return "0";
  const uiUnits = (rawUnits * multiplierWad) / WAD;
  return formatUnits(uiUnits, decimals);
}

// ── Catalog cache (5-minute TTL, stale-safe) ──────────────────────────────────

const CATALOG_TTL_MS = 5 * 60 * 1000;
let catalogCache: { fetchedAt: number; stocks: TokenizedStockRecord[]; byAddress: Map<string, TokenizedStockRecord> } | null = null;
let inflightCatalog: Promise<{ stocks: TokenizedStockRecord[]; byAddress: Map<string, TokenizedStockRecord> }> | null = null;

async function fetchCoinbaseCatalog(): Promise<{
  stocks: TokenizedStockRecord[];
  byAddress: Map<string, TokenizedStockRecord>;
}> {
  const stocks: TokenizedStockRecord[] = [];
  const byAddress = new Map<string, TokenizedStockRecord>();

  let pageToken: string | undefined;
  const MAX_PAGES = 4;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(COINBASE_STOCKS_API_URL);
    url.searchParams.set("page_size", "250");
    url.searchParams.set("include_zero_supply", "false");
    if (pageToken) url.searchParams.set("page_token", pageToken);

    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Coinbase Tokenized Stocks API returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as { tokens?: RawApiToken[]; next_page_token?: string };
    for (const raw of json.tokens ?? []) {
      const normalized = normalizeApiStock(raw);
      if (!normalized) continue;
      const key = normalized.contractAddress.toLowerCase();
      if (!byAddress.has(key)) {
        byAddress.set(key, normalized);
        stocks.push(normalized);
      }
    }
    if (!json.next_page_token) break;
    pageToken = json.next_page_token;
  }

  return { stocks, byAddress };
}

async function loadCatalogForNetwork(): Promise<{
  stocks: TokenizedStockRecord[];
  byAddress: Map<string, TokenizedStockRecord>;
}> {
  // Base Mainnet ALWAYS uses Coinbase's official catalog exclusively.
  if (BASE.network === "mainnet") {
    return fetchCoinbaseCatalog();
  }

  // Base Sepolia: if NEXT_PUBLIC_BASE_TEST_STOCKS is configured, use those
  // deployed TestB20Stock contracts as the allowlist and enrich them with real
  // Coinbase icons, names, and NAV reference prices by symbol (best-effort).
  const testStocks = parseTestnetStocksEnv(process.env.NEXT_PUBLIC_BASE_TEST_STOCKS);
  if (testStocks.length === 0) {
    return fetchCoinbaseCatalog();
  }

  const refBySymbol = new Map<string, TokenizedStockRecord>();
  try {
    const ref = await fetchCoinbaseCatalog();
    for (const s of ref.stocks) {
      refBySymbol.set(s.symbol.toLowerCase(), s);
    }
  } catch {
    // Offline or API throttled — defaults still let testnet work cleanly.
  }

  const client = getBasePublicClient();
  const multipliers = await client
    .multicall({
      contracts: testStocks.map((s) => ({
        address: s.contractAddress,
        abi: B20_STOCK_ABI,
        functionName: "uiMultiplier" as const,
      })),
      allowFailure: true,
    })
    .catch(() => null);

  const enriched: TokenizedStockRecord[] = testStocks.map((t, idx) => {
    const ref = refBySymbol.get(t.symbol.toLowerCase());
    const multRes = multipliers?.[idx];
    const onchainMult =
      multRes?.status === "success" ? Number(formatUnits(multRes.result as bigint, 18)) : null;

    return {
      ...t,
      name: ref?.name ?? t.name,
      iconUrl: ref?.iconUrl ?? t.iconUrl,
      navPrice: ref?.navPrice ?? t.navPrice,
      navPriceUpdatedAt: ref?.navPriceUpdatedAt ?? t.navPriceUpdatedAt,
      multiplier: onchainMult && Number.isFinite(onchainMult) && onchainMult > 0 ? onchainMult : t.multiplier,
      isTestnetMock: true,
    };
  });

  const byAddress = new Map(enriched.map((s) => [s.contractAddress.toLowerCase(), s]));
  return { stocks: enriched, byAddress };
}

export async function getTokenizedStocksCatalog(forceRefresh = false): Promise<{
  stocks: TokenizedStockRecord[];
  byAddress: Map<string, TokenizedStockRecord>;
}> {
  const now = Date.now();
  if (!forceRefresh && catalogCache && now - catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return { stocks: catalogCache.stocks, byAddress: catalogCache.byAddress };
  }

  if (!inflightCatalog) {
    inflightCatalog = loadCatalogForNetwork()
      .then((result) => {
        catalogCache = { fetchedAt: Date.now(), ...result };
        return result;
      })
      .finally(() => {
        inflightCatalog = null;
      });
  }

  try {
    return await inflightCatalog;
  } catch (err) {
    // Serve stale cache if Coinbase's read-only API is briefly unavailable.
    if (catalogCache) {
      return { stocks: catalogCache.stocks, byAddress: catalogCache.byAddress };
    }
    throw err;
  }
}

export function findVerifiedStock(
  contractAddress: string,
  byAddress: Map<string, TokenizedStockRecord>,
): TokenizedStockRecord | null {
  if (!isAddress(contractAddress)) return null;
  return byAddress.get(contractAddress.toLowerCase()) ?? null;
}

// ── Base onchain reads & transfer preflight ───────────────────────────────────

let cachedBaseClient: PublicClient | null = null;

export function getBasePublicClient(): PublicClient {
  if (!cachedBaseClient) {
    cachedBaseClient = createPublicClient({
      chain: BASE.chain,
      transport: http(BASE.rpcUrl),
    });
  }
  return cachedBaseClient;
}

export async function readBaseEthBalance(address: `0x${string}`): Promise<string> {
  const wei = await getBasePublicClient().getBalance({ address });
  return formatUnits(wei, 18);
}

/**
 * Batch-read onchain B20 balances (`balanceOf`, `balanceOfUI`, `uiMultiplier`)
 * for a wallet on Base using multicall3. Only returns stocks with balance > 0
 * (or all requested stocks when `includeZero` is true).
 */
export async function readWalletStockHoldings(
  wallet: `0x${string}`,
  stocks: TokenizedStockRecord[],
): Promise<Record<string, StockHolding>> {
  if (stocks.length === 0) return {};
  const client = getBasePublicClient();
  const holdings: Record<string, StockHolding> = {};

  // Batch in chunks of 60 stocks (120 calls per multicall) to stay well within
  // public Base RPC payload limits.
  const CHUNK_SIZE = 60;
  for (let i = 0; i < stocks.length; i += CHUNK_SIZE) {
    const slice = stocks.slice(i, i + CHUNK_SIZE);
    const contracts = slice.flatMap((s) => [
      {
        address: s.contractAddress,
        abi: B20_STOCK_ABI,
        functionName: "balanceOf" as const,
        args: [wallet] as const,
      },
      {
        address: s.contractAddress,
        abi: B20_STOCK_ABI,
        functionName: "balanceOfUI" as const,
        args: [wallet] as const,
      },
    ]);

    const results = await client.multicall({ contracts, allowFailure: true }).catch(() => null);
    if (!results) continue;

    for (let j = 0; j < slice.length; j++) {
      const stock = slice[j];
      const rawRes = results[j * 2];
      const uiRes = results[j * 2 + 1];
      if (rawRes?.status !== "success") continue;
      const rawBal = rawRes.result as bigint;
      if (rawBal <= 0n) continue;

      const multiplierWad = multiplierToWad(stock.multiplier);
      const uiBal =
        uiRes?.status === "success"
          ? (uiRes.result as bigint)
          : (rawBal * multiplierWad) / WAD;
      const uiStr = formatUnits(uiBal, stock.decimals);
      const usdValue =
        stock.navPrice !== null ? Number((Number(uiStr) * stock.navPrice).toFixed(2)) : null;

      holdings[stock.contractAddress.toLowerCase()] = {
        contractAddress: stock.contractAddress,
        rawBalance: rawBal.toString(),
        uiBalance: uiStr,
        uiMultiplierWad: multiplierWad.toString(),
        usdValue,
      };
    }
  }

  return holdings;
}

export type PreflightResult =
  | {
      ok: true;
      rawBalance: bigint;
      uiMultiplierWad: bigint;
      ethBalanceWei: bigint;
    }
  | {
      ok: false;
      code:
        | "paused"
        | "insufficient_stock"
        | "insufficient_eth_gas"
        | "policy_or_revert";
      message: string;
    };

/**
 * Onchain security preflight before preparing or signing a B20 stock transfer:
 *   1. Checks whether transfers are paused.
 *   2. Reads live `balanceOf`, `uiMultiplier`, and ETH gas balance on Base.
 *   3. Runs `simulateContract` (`eth_call` of `transfer(to, rawAmount)`) so any
 *      B20 compliance policy block (allowlist/blocklist) or contract pause is
 *      caught BEFORE the user signs or burns gas.
 */
export async function preflightStockTransfer(args: {
  stock: TokenizedStockRecord;
  from: `0x${string}`;
  to: `0x${string}`;
  rawAmount: bigint;
}): Promise<PreflightResult> {
  if (args.stock.transferPaused) {
    return {
      ok: false,
      code: "paused",
      message: `Transfers for ${args.stock.symbol} are currently paused by the issuer.`,
    };
  }

  const client = getBasePublicClient();

  const [rawBalance, uiMultiplierWad, ethBalanceWei] = await Promise.all([
    client
      .readContract({
        address: args.stock.contractAddress,
        abi: B20_STOCK_ABI,
        functionName: "balanceOf",
        args: [args.from],
      })
      .catch(() => 0n),
    client
      .readContract({
        address: args.stock.contractAddress,
        abi: B20_STOCK_ABI,
        functionName: "uiMultiplier",
      })
      .catch(() => multiplierToWad(args.stock.multiplier)),
    client.getBalance({ address: args.from }).catch(() => 0n),
  ]);

  if (rawBalance < args.rawAmount) {
    return {
      ok: false,
      code: "insufficient_stock",
      message: `Insufficient ${args.stock.symbol} balance on ${BASE.chain.name}.`,
    };
  }

  if (ethBalanceWei === 0n) {
    return {
      ok: false,
      code: "insufficient_eth_gas",
      message: `Your wallet needs a tiny amount of ETH on ${BASE.chain.name} to cover network gas.`,
    };
  }

  try {
    await client.simulateContract({
      account: args.from,
      address: args.stock.contractAddress,
      abi: B20_STOCK_ABI,
      functionName: "transfer",
      args: [args.to, args.rawAmount],
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isPolicy = /policy|authorized|allowlist|blocklist|restricted|compliance|frozen|paused/i.test(rawMsg);
    return {
      ok: false,
      code: "policy_or_revert",
      message: isPolicy
        ? `Transfer blocked by ${args.stock.symbol}'s onchain B20 compliance policy for this sender or recipient.`
        : `Onchain simulation reverted for ${args.stock.symbol} — verify balance, gas, and recipient eligibility.`,
    };
  }

  return { ok: true, rawBalance, uiMultiplierWad, ethBalanceWei };
}

const ERC20_TRANSFER_EVENT = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

export type BaseStockTransfer = {
  id: string;
  direction: "in" | "out";
  tokenAddress: `0x${string}`;
  symbol: string;
  name: string;
  underlyingTicker: string;
  iconUrl: string | null;
  rawAmount: string;
  uiShares: string;
  usdValue: number | null;
  counterpartyAddress: `0x${string}`;
  txHash: `0x${string}`;
  blockNumber: bigint;
  timestamp: string | null;
};

const STOCK_LOGS_CHUNK = 199n; // Public Base RPCs cap eth_getLogs to 200 blocks
const STOCK_LOGS_LOOKBACK = 4_000n;
const STOCK_LOGS_BUDGET_MS = 3_000;

type BlockscoutTransferItem = {
  transaction_hash?: string;
  tx_hash?: string;
  log_index?: number | string;
  block_number?: number | string;
  timestamp?: string | null;
  from?: { hash?: string } | null;
  to?: { hash?: string } | null;
  token?: { address?: string; address_hash?: string } | null;
  total?: { value?: string } | null;
};

async function readBlockscoutStockTransfers(
  self: `0x${string}`,
  byAddress: Map<string, TokenizedStockRecord>,
  limit: number,
): Promise<BaseStockTransfer[] | null> {
  const url = `${BASE.blockscoutUrl}/api/v2/addresses/${self}/token-transfers?type=ERC-20`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(4_500),
  }).catch(() => null);
  if (!res || !res.ok) return null;

  const data = (await res.json().catch(() => null)) as { items?: BlockscoutTransferItem[] } | null;
  if (!Array.isArray(data?.items)) return null;

  const out: BaseStockTransfer[] = [];
  for (const item of data.items) {
    const tokenRaw = item.token?.address_hash ?? item.token?.address ?? "";
    const stock = byAddress.get(tokenRaw.toLowerCase());
    if (!stock) continue;

    const hash = item.transaction_hash ?? item.tx_hash ?? "";
    const fromRaw = item.from?.hash ?? "";
    const toRaw = item.to?.hash ?? "";
    const valStr = item.total?.value ?? "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash) || !isAddress(fromRaw) || !isAddress(toRaw) || !/^\d+$/.test(valStr)) {
      continue;
    }

    const value = BigInt(valStr);
    if (value <= 0n) continue;

    const fromAddr = getAddress(fromRaw);
    const toAddr = getAddress(toRaw);
    const inbound = toAddr.toLowerCase() === self.toLowerCase();
    const counterparty = inbound ? fromAddr : toAddr;
    const multWad = multiplierToWad(stock.multiplier);
    const uiShares = rawUnitsToUiShares(value, stock.decimals, multWad);
    const numShares = Number(uiShares);
    const usdValue =
      stock.navPrice !== null && Number.isFinite(numShares)
        ? Number((numShares * stock.navPrice).toFixed(2))
        : null;

    const logIndex = Number(item.log_index ?? 0);
    const blockNumber = item.block_number ? BigInt(item.block_number) : 0n;

    out.push({
      id: `${hash.toLowerCase()}:${Number.isFinite(logIndex) ? logIndex : 0}`,
      direction: inbound ? "in" : "out",
      tokenAddress: stock.contractAddress,
      symbol: stock.symbol,
      name: stock.name,
      underlyingTicker: stock.underlyingTicker,
      iconUrl: stock.iconUrl,
      rawAmount: value.toString(),
      uiShares,
      usdValue,
      counterpartyAddress: counterparty,
      txHash: hash as `0x${string}`,
      blockNumber,
      timestamp: item.timestamp ?? null,
    });

    if (out.length >= limit) break;
  }

  return out;
}

/**
 * Read recent onchain B20 stock Transfer history on Base for a wallet.
 *
 * Uses Base Blockscout's free v2 token-transfers API first (full history in one
 * request, bypassing public Base RPC's 200-block `eth_getLogs` range cap), and
 * falls back to bounded 199-block `eth_getLogs` chunks if Blockscout is down.
 * Only returns transfers for verified catalog contract addresses.
 */
export async function readWalletStockTransfers(
  wallet: `0x${string}`,
  stocks: TokenizedStockRecord[],
  opts?: { budgetMs?: number; lookbackBlocks?: bigint; limit?: number },
): Promise<BaseStockTransfer[]> {
  if (stocks.length === 0) return [];
  const self = getAddress(wallet);
  const byAddress = new Map<string, TokenizedStockRecord>();
  const addresses: `0x${string}`[] = [];
  for (const s of stocks) {
    byAddress.set(s.contractAddress.toLowerCase(), s);
    addresses.push(s.contractAddress);
  }

  const limit = opts?.limit ?? 30;

  // Primary: Blockscout v2 indexed ERC-20 transfers (covers full history).
  const indexed = await readBlockscoutStockTransfers(self, byAddress, limit);
  if (indexed !== null) return indexed;

  // Fallback: bounded 199-block eth_getLogs walk on Base RPC.
  const client = getBasePublicClient();
  const budgetMs = opts?.budgetMs ?? STOCK_LOGS_BUDGET_MS;
  const lookback = opts?.lookbackBlocks ?? STOCK_LOGS_LOOKBACK;
  const deadline = Date.now() + budgetMs;

  const head = await client.getBlockNumber();
  const oldest = head > lookback ? head - lookback : 0n;

  type RawLog = {
    address: `0x${string}`;
    transactionHash: `0x${string}` | null;
    logIndex: number | null;
    blockNumber: bigint | null;
    args: { from?: `0x${string}`; to?: `0x${string}`; value?: bigint };
  };

  const collected: RawLog[] = [];

  for (let toBlock = head; toBlock > oldest; ) {
    const fromBlock = toBlock - STOCK_LOGS_CHUNK > oldest ? toBlock - STOCK_LOGS_CHUNK : oldest;
    const baseFilter = {
      address: addresses.length === 1 ? addresses[0] : addresses,
      event: ERC20_TRANSFER_EVENT,
      fromBlock,
      toBlock,
      strict: true,
    } as const;

    const [incoming, outgoing] = await Promise.all([
      client.getLogs({ ...baseFilter, args: { to: self } }).catch(() => []),
      client.getLogs({ ...baseFilter, args: { from: self } }).catch(() => []),
    ]);

    collected.push(...(incoming as RawLog[]), ...(outgoing as RawLog[]));
    toBlock = fromBlock - 1n;
    if (collected.length >= limit * 2 || Date.now() > deadline) break;
  }

  // Dedupe by txHash + logIndex and sort newest block first.
  const seen = new Set<string>();
  const unique: RawLog[] = [];
  for (const log of collected) {
    if (!log.transactionHash || log.blockNumber === null) continue;
    const key = `${log.transactionHash.toLowerCase()}:${log.logIndex ?? 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(log);
  }
  unique.sort((a, b) => Number((b.blockNumber ?? 0n) - (a.blockNumber ?? 0n)));
  const top = unique.slice(0, limit);

  // Resolve timestamps for unique blocks in parallel (bounded to top rows).
  const uniqueBlocks = [...new Set(top.map((l) => l.blockNumber!).filter(Boolean))];
  const blockTimes = new Map<bigint, string>();
  await Promise.all(
    uniqueBlocks.slice(0, 15).map(async (bn) => {
      try {
        const blk = await client.getBlock({ blockNumber: bn });
        blockTimes.set(bn, new Date(Number(blk.timestamp) * 1000).toISOString());
      } catch {
        // timestamp optional
      }
    }),
  );

  const out: BaseStockTransfer[] = [];
  for (const log of top) {
    const stock = byAddress.get(log.address.toLowerCase());
    if (!stock || !log.transactionHash || log.blockNumber === null) continue;
    const fromAddr = log.args.from ? getAddress(log.args.from) : null;
    const toAddr = log.args.to ? getAddress(log.args.to) : null;
    const value = log.args.value ?? 0n;
    if (!fromAddr || !toAddr || value <= 0n) continue;

    const inbound = toAddr.toLowerCase() === self.toLowerCase();
    const counterparty = inbound ? fromAddr : toAddr;
    const multWad = multiplierToWad(stock.multiplier);
    const uiShares = rawUnitsToUiShares(value, stock.decimals, multWad);
    const numShares = Number(uiShares);
    const usdValue =
      stock.navPrice !== null && Number.isFinite(numShares)
        ? Number((numShares * stock.navPrice).toFixed(2))
        : null;

    out.push({
      id: `${log.transactionHash.toLowerCase()}:${log.logIndex ?? 0}`,
      direction: inbound ? "in" : "out",
      tokenAddress: stock.contractAddress,
      symbol: stock.symbol,
      name: stock.name,
      underlyingTicker: stock.underlyingTicker,
      iconUrl: stock.iconUrl,
      rawAmount: value.toString(),
      uiShares,
      usdValue,
      counterpartyAddress: counterparty,
      txHash: log.transactionHash,
      blockNumber: log.blockNumber,
      timestamp: blockTimes.get(log.blockNumber) ?? null,
    });
  }

  return out;
}

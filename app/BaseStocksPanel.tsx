"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import confetti from "canvas-confetti";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Fuel,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  UserCheck,
  Wallet,
} from "lucide-react";
import { formatUnits, getAddress, isAddress, parseUnits } from "viem";
import { waitForTransactionReceipt } from "wagmi/actions";
import { BASE, BASE_LABEL, baseAddressUrl, baseTxUrl } from "@/lib/base-chain";
import { B20_STOCK_ABI, type StockHolding, type TokenizedStockRecord } from "@/lib/base-stocks";
import { baseWalletClient, wagmiConfig } from "@/lib/wagmi";
import { StockLogo } from "@/components/StockLogo";
import { payErrorMessage, walletPost } from "./signed-send";

type CatalogResponse = {
  network: {
    mode: "mainnet" | "testnet";
    chainId: number;
    label: string;
    explorerUrl: string;
  };
  wallet: string | null;
  ethBalance: string | null;
  stocks: TokenizedStockRecord[];
  holdings: Record<string, StockHolding>;
  fetchedAt: string;
};

type ResolvedRecipient =
  | {
      kind: "address";
      address: `0x${string}`;
      label: string;
      self: boolean;
    }
  | {
      kind: "handle";
      address: `0x${string}`;
      provider: string;
      handle: string;
      name: string | null;
      avatarUrl: string | null;
      label: string;
      self: boolean;
    };

type PreflightState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "ok"; rawUnits: string; ethBalanceWei: string }
  | { status: "error"; code?: string; message: string };

type SendStage = "idle" | "preflight" | "signing" | "confirming" | "done" | "error";

type StockFilter = "all" | "holdings" | "equities" | "etfs";
type RecipientMode = "handle" | "address";
type HandleProvider = "x" | "discord" | "email";

const COMPLIANCE_STORAGE_KEY = "splitsy:base-stocks-eligibility-v1";
const BASE_BLUE = "#0052FF";

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function formatUsd(val: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
}

function formatShares(rawStr: string, maxDecimals = 4): string {
  const num = Number(rawStr);
  if (!Number.isFinite(num) || num === 0) return "0";
  if (num < 0.0001) return "<0.0001";
  return num.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

function formatEth(ethStr: string | null): string {
  if (!ethStr) return "0 ETH";
  const num = Number(ethStr);
  if (!Number.isFinite(num) || num <= 0) return "0 ETH";
  if (num < 0.00001) return "<0.00001 ETH";
  return `${num.toFixed(num < 0.01 ? 5 : 4)} ETH`;
}

export default function BaseStocksPanel({
  socialWalletAddress,
  browserWalletAddress,
}: {
  socialWalletAddress: string | null;
  browserWalletAddress: string | null;
}) {
  const activeWallet = socialWalletAddress ?? browserWalletAddress;
  const walletMode: "social" | "browser" | "none" = socialWalletAddress
    ? "social"
    : browserWalletAddress
      ? "browser"
      : "none";

  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<StockFilter>("all");
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);

  // Transfer composer state
  const [recipientMode, setRecipientMode] = useState<RecipientMode>("handle");
  const [handleProvider, setHandleProvider] = useState<HandleProvider>("x");
  const [recipientInput, setRecipientInput] = useState("");
  const [resolvingRecipient, setResolvingRecipient] = useState(false);
  const [resolvedRecipient, setResolvedRecipient] = useState<ResolvedRecipient | null>(null);
  const [recipientError, setRecipientError] = useState<string | null>(null);

  const [inputUnit, setInputUnit] = useState<"shares" | "usd">("shares");
  const [amountInput, setAmountInput] = useState("");
  const [useMaxRaw, setUseMaxRaw] = useState(false);

  const [preflight, setPreflight] = useState<PreflightState>({ status: "idle" });
  const [eligibilityConfirmed, setEligibilityConfirmed] = useState(false);

  const [sendStage, setSendStage] = useState<SendStage>("idle");
  const [sendError, setSendError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    txHash: string;
    explorerUrl: string;
    symbol: string;
    shares: string;
    recipientLabel: string;
  } | null>(null);

  const [copiedWallet, setCopiedWallet] = useState(false);
  const preflightAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      if (localStorage.getItem(COMPLIANCE_STORAGE_KEY) === "accepted") {
        setEligibilityConfirmed(true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleEligibility = (checked: boolean) => {
    setEligibilityConfirmed(checked);
    try {
      if (checked) localStorage.setItem(COMPLIANCE_STORAGE_KEY, "accepted");
      else localStorage.removeItem(COMPLIANCE_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const fetchCatalog = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);

      try {
        const qs = activeWallet ? `?wallet=${encodeURIComponent(activeWallet)}` : "";
        const res = await fetch(`/api/base/stocks${qs}`, { cache: "no-store" });
        const data = (await res.json()) as CatalogResponse & { error?: string };
        if (!res.ok) throw new Error(data.error ?? "Failed to load tokenized stocks");
        setCatalog(data);
        setSelectedAddress((prev) => {
          if (prev && data.stocks.some((s) => s.contractAddress.toLowerCase() === prev.toLowerCase())) {
            return prev;
          }
          // Prefer a held stock first, otherwise first stock in catalog
          const firstHeld = data.stocks.find((s) => data.holdings[s.contractAddress.toLowerCase()]);
          return (firstHeld ?? data.stocks[0])?.contractAddress ?? null;
        });
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "Could not load Base tokenized stocks.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeWallet],
  );

  useEffect(() => {
    void fetchCatalog(false);
  }, [fetchCatalog]);

  // Derived portfolio metrics
  const portfolioSummary = useMemo(() => {
    if (!catalog) return { totalUsd: 0, heldCount: 0 };
    const entries = Object.values(catalog.holdings);
    const totalUsd = entries.reduce((acc, h) => acc + (h.usdValue ?? 0), 0);
    return { totalUsd, heldCount: entries.length };
  }, [catalog]);

  // Filtered & sorted stocks (held positions float to the top)
  const visibleStocks = useMemo(() => {
    if (!catalog) return [];
    const q = search.trim().toLowerCase();
    return catalog.stocks
      .filter((s) => {
        const key = s.contractAddress.toLowerCase();
        const held = Boolean(catalog.holdings[key]);
        if (filter === "holdings" && !held) return false;
        if (filter === "etfs" && !(s.instrumentType?.toLowerCase().includes("etf") || /\betf\b/i.test(s.name))) {
          return false;
        }
        if (filter === "equities" && (s.instrumentType?.toLowerCase().includes("etf") || /\betf\b/i.test(s.name))) {
          return false;
        }
        if (!q) return true;
        return (
          s.symbol.toLowerCase().includes(q) ||
          s.underlyingTicker.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.contractAddress.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aHeld = catalog.holdings[a.contractAddress.toLowerCase()];
        const bHeld = catalog.holdings[b.contractAddress.toLowerCase()];
        if (aHeld && !bHeld) return -1;
        if (!aHeld && bHeld) return 1;
        if (aHeld && bHeld) return (bHeld.usdValue ?? 0) - (aHeld.usdValue ?? 0);
        return (b.totalSupply ?? 0) - (a.totalSupply ?? 0);
      });
  }, [catalog, filter, search]);

  const selectedStock = useMemo(() => {
    if (!catalog || !selectedAddress) return null;
    return (
      catalog.stocks.find((s) => s.contractAddress.toLowerCase() === selectedAddress.toLowerCase()) ??
      null
    );
  }, [catalog, selectedAddress]);

  const selectedHolding = useMemo(() => {
    if (!catalog || !selectedStock) return null;
    return catalog.holdings[selectedStock.contractAddress.toLowerCase()] ?? null;
  }, [catalog, selectedStock]);

  // Compute effective share quantity string from either Shares or USD input
  const effectiveShares = useMemo(() => {
    const clean = amountInput.trim();
    if (!clean || !/^\d*\.?\d+$/.test(clean)) return "";
    const num = Number(clean);
    if (!Number.isFinite(num) || num <= 0) return "";
    if (inputUnit === "shares") return clean;
    if (!selectedStock?.navPrice || selectedStock.navPrice <= 0) return "";
    const shares = num / selectedStock.navPrice;
    return shares.toFixed(Math.min(selectedStock.decimals, 8)).replace(/\.?0+$/, "");
  }, [amountInput, inputUnit, selectedStock]);

  const estimatedUsd = useMemo(() => {
    if (!effectiveShares || !selectedStock?.navPrice) return null;
    const n = Number(effectiveShares);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n * selectedStock.navPrice;
  }, [effectiveShares, selectedStock]);

  // Debounced recipient resolution
  useEffect(() => {
    const raw = recipientInput.trim();
    setRecipientError(null);
    setResolvedRecipient(null);
    if (!raw) {
      setResolvingRecipient(false);
      return;
    }

    if (recipientMode === "address" || isAddress(raw)) {
      if (isAddress(raw)) {
        const addr = getAddress(raw);
        setResolvedRecipient({
          kind: "address",
          address: addr,
          label: shortAddr(addr),
          self: Boolean(activeWallet && activeWallet.toLowerCase() === addr.toLowerCase()),
        });
      } else if (raw.length >= 6) {
        setRecipientError("Enter a valid 42-character Base (0x…) address.");
      }
      setResolvingRecipient(false);
      return;
    }

    // Handle lookup via server (requires signed-in session)
    const timer = setTimeout(async () => {
      setResolvingRecipient(true);
      try {
        const res = await fetch("/api/base/stocks/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: handleProvider, query: raw }),
        });
        const data = await res.json();
        if (!res.ok) {
          setRecipientError(data.error ?? "Could not resolve handle.");
          setResolvedRecipient(null);
        } else {
          setResolvedRecipient(data as ResolvedRecipient);
        }
      } catch {
        setRecipientError("Network error while resolving handle.");
      } finally {
        setResolvingRecipient(false);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [recipientInput, recipientMode, handleProvider, activeWallet]);

  // Live onchain B20 preflight check (simulateContract + balance + gas)
  useEffect(() => {
    preflightAbort.current?.abort();
    if (
      !selectedStock ||
      !activeWallet ||
      !resolvedRecipient ||
      resolvedRecipient.self ||
      !effectiveShares
    ) {
      setPreflight({ status: "idle" });
      return;
    }

    const controller = new AbortController();
    preflightAbort.current = controller;

    const timer = setTimeout(async () => {
      setPreflight({ status: "checking" });
      try {
        const payload: Record<string, unknown> = {
          tokenAddress: selectedStock.contractAddress,
          from: activeWallet,
          to: resolvedRecipient.address,
          shares: effectiveShares,
        };
        if (useMaxRaw && selectedHolding) {
          payload.rawAmount = selectedHolding.rawBalance;
        }
        const res = await fetch("/api/base/stocks/preflight", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok || data.ok === false) {
          setPreflight({
            status: "error",
            code: data.code,
            message: data.message ?? data.error ?? "Transfer preflight failed.",
          });
        } else {
          setPreflight({
            status: "ok",
            rawUnits: data.rawUnits,
            ethBalanceWei: data.ethBalanceWei,
          });
        }
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setPreflight({ status: "idle" });
      }
    }, 380);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [selectedStock, activeWallet, resolvedRecipient, effectiveShares, useMaxRaw, selectedHolding]);

  function applyPercent(pct: number) {
    if (!selectedHolding || !selectedStock) return;
    if (pct === 100) {
      setUseMaxRaw(true);
      if (inputUnit === "shares") {
        setAmountInput(selectedHolding.uiBalance);
      } else if (selectedStock.navPrice) {
        setAmountInput((Number(selectedHolding.uiBalance) * selectedStock.navPrice).toFixed(2));
      }
      return;
    }
    setUseMaxRaw(false);
    const uiVal = (Number(selectedHolding.uiBalance) * pct) / 100;
    if (inputUnit === "shares") {
      setAmountInput(uiVal.toFixed(Math.min(selectedStock.decimals, 6)).replace(/\.?0+$/, ""));
    } else if (selectedStock.navPrice) {
      setAmountInput((uiVal * selectedStock.navPrice).toFixed(2));
    }
  }

  async function handleCopyWallet() {
    if (!activeWallet) return;
    await navigator.clipboard.writeText(activeWallet).catch(() => {});
    setCopiedWallet(true);
    setTimeout(() => setCopiedWallet(false), 1800);
  }

  async function handleSendStock() {
    if (!selectedStock || !resolvedRecipient || !effectiveShares || !activeWallet) return;
    if (resolvedRecipient.self || !eligibilityConfirmed) return;

    setSendError(null);
    setReceipt(null);
    setSendStage("preflight");

    try {
      if (walletMode === "social") {
        setSendStage("signing");
        const body: Record<string, unknown> = {
          tokenAddress: selectedStock.contractAddress,
          to: resolvedRecipient.address,
          shares: effectiveShares,
        };
        if (useMaxRaw && selectedHolding) {
          body.rawAmount = selectedHolding.rawBalance;
        } else if (preflight.status === "ok") {
          body.rawAmount = preflight.rawUnits;
        }

        const result = await walletPost("/api/base/stocks/send", body);
        if (!result.ok) {
          throw new Error(payErrorMessage(result.error));
        }

        const txHash = String(result.data.txHash ?? result.data.txId ?? "");
        const explorerUrl = String(result.data.explorerUrl ?? baseTxUrl(txHash));
        setSendStage("done");
        setReceipt({
          txHash,
          explorerUrl,
          symbol: selectedStock.symbol,
          shares: effectiveShares,
          recipientLabel: resolvedRecipient.label,
        });
      } else if (walletMode === "browser") {
        setSendStage("signing");
        const walletClient = await baseWalletClient();
        const rawUnits =
          useMaxRaw && selectedHolding
            ? BigInt(selectedHolding.rawBalance)
            : preflight.status === "ok"
              ? BigInt(preflight.rawUnits)
              : parseUnits(effectiveShares, selectedStock.decimals);

        const hash = await walletClient.writeContract({
          address: selectedStock.contractAddress,
          abi: B20_STOCK_ABI,
          functionName: "transfer",
          args: [resolvedRecipient.address, rawUnits],
          chain: BASE.chain,
          account: getAddress(activeWallet),
        });

        setSendStage("confirming");
        const txReceipt = await waitForTransactionReceipt(wagmiConfig, {
          chainId: BASE.chainId,
          hash,
        });
        if (txReceipt.status === "reverted") {
          throw new Error("Transaction reverted on Base — check B20 compliance policy and balance.");
        }

        setSendStage("done");
        setReceipt({
          txHash: hash,
          explorerUrl: baseTxUrl(hash),
          symbol: selectedStock.symbol,
          shares: effectiveShares,
          recipientLabel: resolvedRecipient.label,
        });
      } else {
        throw new Error("Sign in or connect a wallet to transfer tokenized stocks on Base.");
      }

      // Celebrate settlement in Base Blue + Splitsy Cyan
      confetti({
        particleCount: 55,
        spread: 68,
        origin: { y: 0.65 },
        colors: [BASE_BLUE, "#3ee6d6", "#17a56b", "#ffffff"],
      });

      setAmountInput("");
      setUseMaxRaw(false);
      void fetchCatalog(true);
    } catch (err) {
      setSendStage("error");
      setSendError(err instanceof Error ? err.message : "Transfer failed on Base.");
    }
  }

  const ethNum = catalog?.ethBalance ? Number(catalog.ethBalance) : null;
  const lowEthGas = activeWallet !== null && ethNum !== null && ethNum === 0;

  const canSubmit =
    Boolean(selectedStock) &&
    !selectedStock?.transferPaused &&
    Boolean(activeWallet) &&
    Boolean(resolvedRecipient) &&
    !resolvedRecipient?.self &&
    Boolean(effectiveShares) &&
    eligibilityConfirmed &&
    preflight.status !== "error" &&
    preflight.status !== "checking" &&
    sendStage !== "preflight" &&
    sendStage !== "signing" &&
    sendStage !== "confirming";

  return (
    <div className="space-y-6">
      {/* ── Hero Portfolio Masthead ────────────────────────────────────────── */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        className="relative overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow-soft)] backdrop-blur-xl sm:p-7"
      >
        {/* Subtle Base electric-blue ambient glow */}
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full opacity-20 blur-3xl"
          style={{ background: `radial-gradient(circle, ${BASE_BLUE} 0%, transparent 70%)` }}
        />

        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase"
                style={{
                  background: "rgba(0, 82, 255, 0.12)",
                  color: BASE_BLUE,
                  border: "1px solid rgba(0, 82, 255, 0.24)",
                }}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#0052FF] animate-pulse" />
                {BASE_LABEL} · B20 Stocks
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-strong)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-soft)]">
                <ShieldCheck size={12} className="text-[var(--success)]" />
                ERC-8056 Verified
              </span>
            </div>

            <h2 className="text-2xl font-semibold tracking-tight text-[var(--text)] sm:text-3xl">
              Tokenized Stocks on Base
            </h2>
            <p className="max-w-2xl text-sm text-[var(--text-soft)]">
              Transfer Coinbase-issued B20 stock shares directly on {BASE_LABEL} to any Splitsy{" "}
              <span className="font-medium text-[var(--text)]">@handle</span> or{" "}
              <span className="font-mono text-xs">0x</span> wallet—using your same Splitsy address, while your bills and
              escrow stay cleanly on Arc.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Portfolio Value Pill */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-strong)] px-4 py-2.5">
              <div className="text-[11px] font-medium tracking-wide text-[var(--text-muted)] uppercase">
                Base Stock Value
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="text-xl font-semibold tabular-nums text-[var(--text)]">
                  {formatUsd(portfolioSummary.totalUsd)}
                </span>
                <span className="text-xs text-[var(--text-muted)]">
                  {portfolioSummary.heldCount} {portfolioSummary.heldCount === 1 ? "position" : "positions"}
                </span>
              </div>
            </div>

            {/* Active Wallet & Gas Pill */}
            {activeWallet ? (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-strong)] px-4 py-2.5">
                <div className="flex items-center justify-between gap-3 text-[11px] font-medium text-[var(--text-muted)] uppercase">
                  <span>{walletMode === "social" ? "Splitsy Wallet" : "Browser Wallet"}</span>
                  <span
                    className={`inline-flex items-center gap-1 ${
                      lowEthGas ? "text-amber-600 dark:text-amber-400" : "text-[var(--text-soft)]"
                    }`}
                  >
                    <Fuel size={11} />
                    {formatEth(catalog?.ethBalance ?? null)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <span className="font-mono text-sm font-medium text-[var(--text)]">
                    {shortAddr(activeWallet)}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyWallet}
                    className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                    title="Copy Base address"
                  >
                    {copiedWallet ? <Check size={13} className="text-[var(--success)]" /> : <Copy size={13} />}
                  </button>
                  <a
                    href={baseAddressUrl(activeWallet)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                    title={`View on ${BASE_LABEL} explorer`}
                  >
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)] px-4 py-3 text-xs text-[var(--text-soft)]">
                <Wallet size={15} />
                Sign in or connect a wallet to view balances &amp; transfer
              </div>
            )}

            <button
              type="button"
              onClick={() => void fetchCatalog(true)}
              disabled={refreshing}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-strong)] text-[var(--text-soft)] transition hover:border-[var(--border-strong)] hover:text-[var(--text)] disabled:opacity-50"
              title="Refresh stock prices & onchain balances"
            >
              <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
            </button>
          </div>
        </div>

        {/* Network Notice when on Base Sepolia */}
        {BASE.network === "testnet" ? (
          <div className="relative mt-4 flex items-start gap-2.5 rounded-xl border border-blue-500/20 bg-blue-500/5 px-3.5 py-2.5 text-xs text-[var(--text-soft)]">
            <Info size={14} className="mt-0.5 shrink-0 text-[#0052FF]" />
            <span>
              Viewing live Coinbase Tokenized Stocks reference data while connected to{" "}
              <strong className="text-[var(--text)]">Base Sepolia</strong>. Set{" "}
              <code className="rounded bg-[var(--surface-muted)] px-1 py-0.5 font-mono text-[11px]">
                NEXT_PUBLIC_BASE_NETWORK=mainnet
              </code>{" "}
              to execute real B20 stock transfers on Base Mainnet.
            </span>
          </div>
        ) : null}
      </motion.section>

      {/* ── Main Two-Column Workspace ──────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Searchable Stock Market & Holdings List */}
        <div className="space-y-4 lg:col-span-7">
          {/* Search + Animated Filter Tabs */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1">
              <Search
                size={15}
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--text-muted)]"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search TSLA, AAPL, NVDA, or 0x contract…"
                className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-strong)] pr-4 pl-10 text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] transition focus:border-[#0052FF] focus:outline-none"
              />
            </div>

            <div className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "holdings", label: `Held (${portfolioSummary.heldCount})` },
                  { id: "equities", label: "Stocks" },
                  { id: "etfs", label: "ETFs" },
                ] as const
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`relative rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      active ? "text-white" : "text-[var(--text-soft)] hover:text-[var(--text)]"
                    }`}
                  >
                    {active ? (
                      <motion.span
                        layoutId="base-stocks-filter-pill"
                        transition={{ type: "spring", stiffness: 420, damping: 32 }}
                        className="absolute inset-0 rounded-lg"
                        style={{ background: BASE_BLUE }}
                      />
                    ) : null}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Stock List */}
          {loading ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
                />
              ))}
            </div>
          ) : loadError ? (
            <div className="rounded-2xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-6 text-sm text-[var(--danger-text)]">
              <p className="font-medium">Could not load Coinbase Tokenized Stocks</p>
              <p className="mt-1 opacity-85">{loadError}</p>
              <button
                type="button"
                onClick={() => void fetchCatalog(false)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-current/25 px-3 py-1.5 text-xs font-medium transition hover:bg-black/5"
              >
                <RefreshCw size={12} /> Try again
              </button>
            </div>
          ) : visibleStocks.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-10 text-center">
              <TrendingUp size={24} className="mx-auto text-[var(--text-muted)]" />
              <p className="mt-3 text-sm font-medium text-[var(--text)]">
                {filter === "holdings"
                  ? "No tokenized stock holdings detected on this wallet yet."
                  : "No matching tokenized stocks found."}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {filter === "holdings"
                  ? "Switch to All to browse every Coinbase B20 stock supported on Base."
                  : "Try searching by ticker (e.g. TSLAc, AAPLc) or company name."}
              </p>
            </div>
          ) : (
            <div className="grid max-h-[680px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
              <AnimatePresence mode="popLayout">
                {visibleStocks.slice(0, 80).map((stock, idx) => {
                  const holding = catalog?.holdings[stock.contractAddress.toLowerCase()];
                  const isSelected =
                    selectedStock?.contractAddress.toLowerCase() === stock.contractAddress.toLowerCase();
                  const hasMultiplierDelta = Math.abs(stock.multiplier - 1) > 0.00005;

                  return (
                    <motion.button
                      key={stock.contractAddress}
                      layout="position"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{
                        duration: 0.2,
                        delay: Math.min(idx * 0.015, 0.18),
                        ease: [0.22, 1, 0.36, 1],
                      }}
                      whileHover={{ y: -2 }}
                      whileTap={{ scale: 0.99 }}
                      type="button"
                      onClick={() => {
                        setSelectedAddress(stock.contractAddress);
                        setUseMaxRaw(false);
                        setSendStage("idle");
                        setSendError(null);
                      }}
                      className={`group relative flex flex-col justify-between rounded-2xl border p-4 text-left transition ${
                        isSelected
                          ? "border-[#0052FF] bg-[var(--surface-strong)] shadow-[0_8px_30px_rgba(0,82,255,0.12)]"
                          : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-strong)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <StockLogo
                            symbol={stock.symbol}
                            underlyingTicker={stock.underlyingTicker}
                            name={stock.name}
                            iconUrl={stock.iconUrl}
                            size={40}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold tracking-tight text-[var(--text)]">
                                {stock.symbol}
                              </span>
                              {stock.transferPaused ? (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                                  Paused
                                </span>
                              ) : hasMultiplierDelta ? (
                                <span
                                  className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
                                  title="ERC-8056 UI share multiplier (includes splits & reinvested dividends)"
                                >
                                  {stock.multiplier.toFixed(4)}×
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-xs text-[var(--text-muted)]">{stock.name}</p>
                          </div>
                        </div>

                        {stock.navPrice !== null ? (
                          <div className="shrink-0 text-right">
                            <div className="text-sm font-semibold tabular-nums text-[var(--text)]">
                              {formatUsd(stock.navPrice)}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">NAV ref</div>
                          </div>
                        ) : null}
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs">
                        {holding ? (
                          <>
                            <span className="font-medium text-[#0052FF] tabular-nums">
                              {formatShares(holding.uiBalance)} shares
                            </span>
                            <span className="font-semibold tabular-nums text-[var(--text)]">
                              {holding.usdValue !== null ? formatUsd(holding.usdValue) : "Held"}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {shortAddr(stock.contractAddress)}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-soft)] transition group-hover:text-[#0052FF]">
                              Select <ArrowUpRight size={12} />
                            </span>
                          </>
                        )}
                      </div>
                    </motion.button>
                  );
                })}
              </AnimatePresence>
            </div>
          )}
        </div>

        {/* Right: High-Craft Transfer Studio */}
        <div className="lg:col-span-5">
          <motion.div
            layout
            className="sticky top-20 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface-strong)] shadow-[var(--shadow-soft)]"
          >
            {/* Selected Stock Header */}
            <AnimatePresence mode="wait">
              {selectedStock ? (
                <motion.div
                  key={selectedStock.contractAddress}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="border-b border-[var(--border)] bg-[var(--surface)] p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3.5">
                      <StockLogo
                        symbol={selectedStock.symbol}
                        underlyingTicker={selectedStock.underlyingTicker}
                        name={selectedStock.name}
                        iconUrl={selectedStock.iconUrl}
                        size={48}
                      />
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-lg font-semibold text-[var(--text)]">
                            Send {selectedStock.symbol}
                          </h3>
                          {selectedStock.instrumentType ? (
                            <span className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)] uppercase">
                              {selectedStock.instrumentType.replace(/_/g, " ")}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-[var(--text-soft)]">{selectedStock.name}</p>
                      </div>
                    </div>

                    <a
                      href={baseAddressUrl(selectedStock.contractAddress)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-strong)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-soft)] transition hover:border-[#0052FF] hover:text-[#0052FF]"
                    >
                      B20 <ExternalLink size={11} />
                    </a>
                  </div>

                  {/* Stock Metadata Strip */}
                  <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-strong)] p-2.5 text-center">
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)] uppercase">Your Shares</div>
                      <div className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--text)]">
                        {selectedHolding ? formatShares(selectedHolding.uiBalance) : "0"}
                      </div>
                    </div>
                    <div className="border-x border-[var(--border)]">
                      <div className="text-[10px] text-[var(--text-muted)] uppercase">NAV Price</div>
                      <div className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--text)]">
                        {selectedStock.navPrice !== null ? formatUsd(selectedStock.navPrice) : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)] uppercase">Multiplier</div>
                      <div className="mt-0.5 font-mono text-xs font-semibold text-[var(--text)]">
                        {selectedStock.multiplier.toFixed(4)}×
                      </div>
                    </div>
                  </div>
                </motion.div>
              ) : (
                <div className="border-b border-[var(--border)] p-5 text-sm text-[var(--text-muted)]">
                  Select a tokenized stock to transfer
                </div>
              )}
            </AnimatePresence>

            {/* Transfer Form */}
            <div className="space-y-4 p-5">
              {/* Recipient Mode Toggle */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold tracking-wide text-[var(--text-soft)] uppercase">
                    Recipient on {BASE_LABEL}
                  </label>
                  <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setRecipientMode("handle");
                        setRecipientInput("");
                      }}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        recipientMode === "handle"
                          ? "bg-[var(--surface-strong)] text-[var(--text)] shadow-xs"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      @Handle
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRecipientMode("address");
                        setRecipientInput("");
                      }}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        recipientMode === "address"
                          ? "bg-[var(--surface-strong)] text-[var(--text)] shadow-xs"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      0x Address
                    </button>
                  </div>
                </div>

                {recipientMode === "handle" ? (
                  <div className="flex gap-2">
                    <select
                      aria-label="Identity provider"
                      value={handleProvider}
                      onChange={(e) => setHandleProvider(e.target.value as HandleProvider)}
                      className="h-11 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text)] focus:border-[#0052FF] focus:outline-none"
                    >
                      <option value="x">X</option>
                      <option value="discord">Discord</option>
                      <option value="email">Email</option>
                    </select>
                    <input
                      type="text"
                      value={recipientInput}
                      onChange={(e) => setRecipientInput(e.target.value)}
                      placeholder={handleProvider === "email" ? "alice@example.com" : "@alice"}
                      className="h-11 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] transition focus:border-[#0052FF] focus:outline-none"
                    />
                  </div>
                ) : (
                  <input
                    type="text"
                    value={recipientInput}
                    onChange={(e) => setRecipientInput(e.target.value)}
                    placeholder="0x71C… Base wallet address"
                    className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 font-mono text-sm text-[var(--text)] placeholder:font-sans placeholder:text-[var(--text-muted)] transition focus:border-[#0052FF] focus:outline-none"
                  />
                )}

                {/* Recipient Resolution Feedback */}
                <AnimatePresence mode="wait">
                  {resolvingRecipient ? (
                    <motion.div
                      key="resolving"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="flex items-center gap-2 text-xs text-[var(--text-muted)]"
                    >
                      <Loader2 size={12} className="animate-spin" /> Resolving Splitsy wallet…
                    </motion.div>
                  ) : recipientError ? (
                    <motion.div
                      key="rec-err"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]"
                    >
                      {recipientError}
                    </motion.div>
                  ) : resolvedRecipient ? (
                    <motion.div
                      key="rec-ok"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                        resolvedRecipient.self
                          ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                          : "border-emerald-500/25 bg-emerald-500/8 text-[var(--text)]"
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <UserCheck
                          size={14}
                          className={resolvedRecipient.self ? "text-amber-500" : "text-emerald-500"}
                        />
                        <span className="truncate font-medium">
                          {resolvedRecipient.self
                            ? "Cannot send to your own wallet"
                            : resolvedRecipient.label}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                        {shortAddr(resolvedRecipient.address)}
                      </span>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>

              {/* Dual-Unit Amount Input */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold tracking-wide text-[var(--text-soft)] uppercase">
                    Amount
                  </label>
                  {selectedStock?.navPrice ? (
                    <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setInputUnit("shares");
                          setAmountInput("");
                          setUseMaxRaw(false);
                        }}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          inputUnit === "shares"
                            ? "bg-[var(--surface-strong)] text-[var(--text)] shadow-xs"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        Shares
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInputUnit("usd");
                          setAmountInput("");
                          setUseMaxRaw(false);
                        }}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          inputUnit === "usd"
                            ? "bg-[var(--surface-strong)] text-[var(--text)] shadow-xs"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        USD
                      </button>
                    </div>
                  ) : null}
                </div>

                <div className="relative">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => {
                      setUseMaxRaw(false);
                      setAmountInput(e.target.value.replace(/[^0-9.]/g, ""));
                    }}
                    placeholder={inputUnit === "shares" ? "0.00" : "0.00"}
                    className="h-14 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] pr-24 pl-4 text-2xl font-semibold tabular-nums text-[var(--text)] placeholder:text-[var(--text-muted)]/50 transition focus:border-[#0052FF] focus:outline-none"
                  />
                  <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-xs font-semibold text-[var(--text-muted)] uppercase">
                    {inputUnit === "shares" ? selectedStock?.symbol ?? "SHARES" : "USD"}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs text-[var(--text-muted)] tabular-nums">
                    {inputUnit === "shares" && estimatedUsd !== null
                      ? `≈ ${formatUsd(estimatedUsd)}`
                      : inputUnit === "usd" && effectiveShares
                        ? `≈ ${formatShares(effectiveShares, 6)} ${selectedStock?.symbol ?? "shares"}`
                        : selectedHolding
                          ? `Available: ${formatShares(selectedHolding.uiBalance)} shares`
                          : "0 shares held"}
                  </div>

                  {selectedHolding ? (
                    <div className="flex items-center gap-1">
                      {[25, 50, 75, 100].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => applyPercent(pct)}
                          className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-soft)] transition hover:border-[#0052FF] hover:text-[#0052FF]"
                        >
                          {pct === 100 ? "MAX" : `${pct}%`}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Live Onchain Security Preflight Indicator */}
              <AnimatePresence mode="wait">
                {preflight.status === "checking" ? (
                  <motion.div
                    key="pf-check"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--text-soft)]"
                  >
                    <Loader2 size={14} className="animate-spin text-[#0052FF]" />
                    Simulating B20 compliance policy &amp; balance on {BASE_LABEL}…
                  </motion.div>
                ) : preflight.status === "ok" ? (
                  <motion.div
                    key="pf-ok"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <ShieldCheck size={15} className="shrink-0" />
                    <span>
                      Verified on {BASE_LABEL} — B20 transfer policy, balance, and ETH gas passed.
                    </span>
                  </motion.div>
                ) : preflight.status === "error" ? (
                  <motion.div
                    key="pf-err"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="flex items-start gap-2 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-xs text-[var(--danger-text)]"
                  >
                    <ShieldAlert size={15} className="mt-0.5 shrink-0" />
                    <span>{preflight.message}</span>
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {/* Compliance / Jurisdiction Attestation */}
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--text-soft)] transition hover:border-[var(--border-strong)]">
                <input
                  type="checkbox"
                  checked={eligibilityConfirmed}
                  onChange={(e) => toggleEligibility(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-[#0052FF]"
                />
                <span>
                  I confirm I am in an eligible jurisdiction outside the United States for{" "}
                  <span className="font-medium text-[var(--text)]">Coinbase Tokenized Stocks</span>{" "}
                  (B20) and understand transfers settle directly on {BASE_LABEL} in raw token units.
                </span>
              </label>

              {/* Primary Submit Button */}
              <motion.button
                type="button"
                whileHover={canSubmit ? { scale: 1.01 } : undefined}
                whileTap={canSubmit ? { scale: 0.985 } : undefined}
                disabled={!canSubmit}
                onClick={() => void handleSendStock()}
                className="relative flex h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white shadow-md transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: canSubmit
                    ? `linear-gradient(135deg, ${BASE_BLUE} 0%, #2563eb 100%)`
                    : "#64748b",
                }}
              >
                {sendStage === "signing" || sendStage === "confirming" || sendStage === "preflight" ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    {sendStage === "signing"
                      ? `Approve ${selectedStock?.symbol ?? "stock"} in wallet…`
                      : sendStage === "confirming"
                        ? `Confirming on ${BASE_LABEL}…`
                        : "Running preflight…"}
                  </>
                ) : (
                  <>
                    <Send size={15} />
                    Transfer {selectedStock?.symbol ?? "Stock"} on {BASE_LABEL}
                  </>
                )}
              </motion.button>

              {/* Error Banner */}
              <AnimatePresence>
                {sendError ? (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-xs text-[var(--danger-text)]"
                  >
                    {sendError}
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {/* Settled Receipt Card */}
              <AnimatePresence>
                {receipt ? (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.96, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ type: "spring", stiffness: 360, damping: 28 }}
                    className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 size={16} />
                        Stock Transfer Confirmed
                      </div>
                      <Sparkles size={14} className="text-emerald-500" />
                    </div>
                    <p className="mt-1.5 text-[var(--text-soft)]">
                      Sent <strong className="text-[var(--text)]">{formatShares(receipt.shares, 6)} {receipt.symbol}</strong> to{" "}
                      <strong className="text-[var(--text)]">{receipt.recipientLabel}</strong> on {BASE_LABEL}.
                    </p>
                    <a
                      href={receipt.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2.5 inline-flex items-center gap-1 font-medium text-[#0052FF] hover:underline"
                    >
                      View on {BASE_LABEL} Explorer <ExternalLink size={12} />
                    </a>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}

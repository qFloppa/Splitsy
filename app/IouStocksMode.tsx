"use client";

import * as Dialog from "@radix-ui/react-dialog";
import confetti from "canvas-confetti";
import gsap from "gsap";
import { ChevronDown, ExternalLink, Mail, Wallet } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { erc20Abi, getAddress, isAddress, parseUnits } from "viem";
import { waitForTransactionReceipt } from "wagmi/actions";
import type { StockActivityItem } from "@/app/api/base/stocks/activity/route";
import type { EnrichedStockAsk } from "@/app/api/base/stocks/asks/route";
import { BASE, BASE_LABEL, baseTxUrl } from "@/lib/base-chain";
import { B20_STOCK_ABI, type StockHolding, type TokenizedStockRecord } from "@/lib/base-stocks";
import {
  BASE_STOCK_ESCROW_ADDRESS,
  handleHash,
  STOCK_HANDLE_ESCROW_ABI,
} from "@/lib/stock-escrow";
import {
  compactTarget,
  detectProvider,
  looksLikeAddress,
  looksLikeEmail,
  nextProvider,
  shortAddress,
  typableAmount,
  type IouSigner,
} from "@/lib/iou";
import { providerDisplay } from "@/lib/provider-display";
import type { IdentityProvider } from "@/lib/types";
import { baseWalletClient, wagmiConfig } from "@/lib/wagmi";
import { DISCORD_PATH, ProviderIcon } from "./ProviderTag";
import { payErrorMessage, walletPost } from "./signed-send";

type OpenStockEscrow = {
  escrow_address: string;
  deposit_id: string;
  token_address: string;
  token_symbol: string;
  provider: string;
  handle: string;
  raw_amount: string;
  ui_shares: string;
  tx_hash: string | null;
};

type CatalogResponse = {
  network: { mode: "mainnet" | "testnet"; chainId: number; label: string; explorerUrl: string };
  escrow?: {
    configured: boolean;
    address: string | null;
    openDeposits: OpenStockEscrow[];
  };
  wallet: string | null;
  ethBalance: string | null;
  stocks: TokenizedStockRecord[];
  holdings: Record<string, StockHolding>;
};

type ResolvedRecipient = {
  kind: "address" | "handle" | "escrow";
  address: `0x${string}`;
  provider?: IdentityProvider;
  handle?: string;
  escrowAddress?: `0x${string}`;
  label: string;
  self: boolean;
};

type PreflightState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "ok"; rawUnits: string }
  | { status: "error"; message: string };

type RecentStockTx = {
  id: string;
  symbol: string;
  iconUrl: string | null;
  underlyingTicker: string;
  shares: string;
  recipientLabel: string;
  txUrl: string;
  txHash: string;
  usdValue: number | null;
};

type StockFilter = "all" | "holdings" | "equities" | "etfs";

const COMPLIANCE_KEY = "splitsy:base-stocks-eligibility-v1";
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const formatUsd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

function formatShares(raw: string, maxDecimals = 4): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || n === 0) return "0";
  if (n < 0.0001) return "<0.0001";
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: maxDecimals });
}

function InlineStockLogo({
  symbol,
  underlyingTicker,
  iconUrl,
  className,
}: {
  symbol: string;
  underlyingTicker: string;
  iconUrl: string | null;
  className: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={className} aria-hidden>
      {iconUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt=""
          src={iconUrl}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="iou-stock-logo-fallback">{underlyingTicker.slice(0, 3).toUpperCase()}</span>
      )}
    </span>
  );
}

export default function IouStocksMode({
  revealed,
  signer,
  signerLabel,
  bothIdentities,
  socialAddress,
  walletAddress,
  onChoosePreferred,
}: {
  revealed: boolean | null;
  signer: IouSigner | null;
  signerLabel: string;
  bothIdentities: boolean;
  socialAddress: string | null;
  walletAddress: string | null;
  onChoosePreferred: (next: IouSigner) => void;
}) {
  const activeWallet = signer === "wallet" ? walletAddress : socialAddress ?? walletAddress;

  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<StockFilter>("all");

  const [direction, setDirection] = useState<"send" | "ask">("send");
  const [note, setNote] = useState("");
  const [target, setTarget] = useState("");
  const [targetFocused, setTargetFocused] = useState(false);
  const [providerPick, setProviderPick] = useState<IdentityProvider>("x");
  const [resolved, setResolved] = useState<ResolvedRecipient | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState("");

  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<"shares" | "usd">("shares");
  const [useMaxRaw, setUseMaxRaw] = useState(false);

  const [eligible, setEligible] = useState(false);
  const [eligibilityOpen, setEligibilityOpen] = useState(false);
  const [preflight, setPreflight] = useState<PreflightState>({ status: "idle" });
  const [busy, setBusy] = useState(false);
  const [fauceting, setFauceting] = useState(false);
  const [reclaimingId, setReclaimingId] = useState<string | null>(null);
  const [payingAskId, setPayingAskId] = useState<string | null>(null);
  const [cancellingAskId, setCancellingAskId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [socialOpen, setSocialOpen] = useState(false);
  const [recentTxs, setRecentTxs] = useState<RecentStockTx[]>([]);
  const [activity, setActivity] = useState<StockActivityItem[]>([]);
  const [incomingAsks, setIncomingAsks] = useState<EnrichedStockAsk[]>([]);
  const [outgoingAsks, setOutgoingAsks] = useState<EnrichedStockAsk[]>([]);

  const ruleRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const stockTokenRef = useRef<HTMLButtonElement>(null);
  const verbRef = useRef<HTMLButtonElement>(null);
  const preflightAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let accepted = false;
    try {
      accepted = localStorage.getItem(COMPLIANCE_KEY) === "accepted";
    } catch {
      // ignore storage errors
    }
    // Sync storage or open the eligibility dialog on the next frame after paint
    // (same pattern as WelcomeDialog.tsx) so SSR/hydration stays clean.
    const id = requestAnimationFrame(() => {
      if (accepted) setEligible(true);
      else setEligibilityOpen(true);
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const confirmEligibility = () => {
    setEligible(true);
    setEligibilityOpen(false);
    setError("");
    try {
      localStorage.setItem(COMPLIANCE_KEY, "accepted");
    } catch {
      // ignore
    }
  };

  const revokeEligibility = () => {
    setEligible(false);
    setEligibilityOpen(false);
    try {
      localStorage.removeItem(COMPLIANCE_KEY);
    } catch {
      // ignore
    }
  };

  // Draw the hairline rule cleanly on mount/reveal (matching USDC mode).
  useEffect(() => {
    const rule = ruleRef.current;
    if (!rule) return;
    if (revealed === null || reduced()) gsap.set(rule, { scaleX: 1 });
    else if (revealed === false) gsap.set(rule, { scaleX: 0 });
    else gsap.to(rule, { scaleX: 1, duration: 0.7, ease: "expo.out", delay: 0.12 });
  }, [revealed]);

  // Animate the inline editorial stock picker open/closed (same GSAP height tween as .iou-archive).
  useEffect(() => {
    const node = pickerRef.current;
    if (!node || !pickerOpen) return;
    if (reduced()) {
      gsap.set(node, { clearProps: "height" });
      return;
    }
    const full = node.scrollHeight;
    gsap.fromTo(
      node,
      { height: 0, autoAlpha: 0 },
      {
        height: full,
        autoAlpha: 1,
        duration: 0.46,
        ease: "expo.out",
        onComplete: () => gsap.set(node, { clearProps: "height" }),
      },
    );
    const ctx = gsap.context(() => {
      gsap.from("[data-stock-opt]", {
        y: 8,
        autoAlpha: 0,
        duration: 0.42,
        ease: "expo.out",
        stagger: 0.025,
        delay: 0.04,
      });
    }, node);
    return () => ctx.revert();
  }, [pickerOpen]);

  const fetchCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const qs = activeWallet ? `?wallet=${encodeURIComponent(activeWallet)}` : "";
      const [res, actRes, asksRes] = await Promise.all([
        fetch(`/api/base/stocks${qs}`, { cache: "no-store" }),
        fetch(`/api/base/stocks/activity${qs}`, { cache: "no-store" }).catch(() => null),
        fetch(`/api/base/stocks/asks${qs}`, { cache: "no-store" }).catch(() => null),
      ]);
      const data = (await res.json()) as CatalogResponse & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not load Base tokenized stocks.");
      setCatalog(data);
      setSelectedAddress((prev) => {
        if (prev && data.stocks.some((s) => s.contractAddress.toLowerCase() === prev.toLowerCase())) {
          return prev;
        }
        const firstHeld = data.stocks.find((s) => data.holdings[s.contractAddress.toLowerCase()]);
        return (firstHeld ?? data.stocks[0])?.contractAddress ?? null;
      });
      if (actRes?.ok) {
        const actData = (await actRes.json()) as { activity?: StockActivityItem[] };
        setActivity(actData.activity ?? []);
      }
      if (asksRes?.ok) {
        const asksData = (await asksRes.json()) as {
          incoming?: EnrichedStockAsk[];
          outgoing?: EnrichedStockAsk[];
        };
        setIncomingAsks(asksData.incoming ?? []);
        setOutgoingAsks(asksData.outgoing ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Base tokenized stocks.");
    } finally {
      setLoadingCatalog(false);
    }
  }, [activeWallet]);

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  const selectedStock = useMemo(() => {
    if (!catalog || !selectedAddress) return null;
    return (
      catalog.stocks.find((s) => s.contractAddress.toLowerCase() === selectedAddress.toLowerCase()) ??
      catalog.stocks[0] ??
      null
    );
  }, [catalog, selectedAddress]);

  const selectedHolding = useMemo(() => {
    if (!catalog || !selectedStock) return null;
    return catalog.holdings[selectedStock.contractAddress.toLowerCase()] ?? null;
  }, [catalog, selectedStock]);

  const heldStocks = useMemo(() => {
    if (!catalog) return [];
    return catalog.stocks
      .filter((s) => Boolean(catalog.holdings[s.contractAddress.toLowerCase()]))
      .sort((a, b) => {
        const av = catalog.holdings[a.contractAddress.toLowerCase()]?.usdValue ?? 0;
        const bv = catalog.holdings[b.contractAddress.toLowerCase()]?.usdValue ?? 0;
        return bv - av;
      });
  }, [catalog]);

  const totalPortfolioUsd = useMemo(() => {
    if (!catalog) return 0;
    return Object.values(catalog.holdings).reduce((acc, h) => acc + (h.usdValue ?? 0), 0);
  }, [catalog]);

  const filteredStocks = useMemo(() => {
    if (!catalog) return [];
    const q = search.trim().toLowerCase();
    return catalog.stocks
      .filter((s) => {
        const held = Boolean(catalog.holdings[s.contractAddress.toLowerCase()]);
        const isEtf = Boolean(s.instrumentType?.toLowerCase().includes("etf") || /\betf\b/i.test(s.name));
        if (filter === "holdings" && !held) return false;
        if (filter === "etfs" && !isEtf) return false;
        if (filter === "equities" && isEtf) return false;
        if (!q) return true;
        return (
          s.symbol.toLowerCase().includes(q) ||
          s.underlyingTicker.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.contractAddress.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ah = catalog.holdings[a.contractAddress.toLowerCase()];
        const bh = catalog.holdings[b.contractAddress.toLowerCase()];
        if (ah && !bh) return -1;
        if (!ah && bh) return 1;
        return (b.totalSupply ?? 0) - (a.totalSupply ?? 0);
      });
  }, [catalog, filter, search]);

  const effectiveShares = useMemo(() => {
    const clean = amount.trim();
    if (!clean || !/^\d*\.?\d+$/.test(clean)) return "";
    const n = Number(clean);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (unit === "shares") return clean;
    if (!selectedStock?.navPrice) return "";
    return (n / selectedStock.navPrice).toFixed(Math.min(selectedStock.decimals, 8)).replace(/\.?0+$/, "");
  }, [amount, unit, selectedStock]);

  const estimatedUsd = useMemo(() => {
    if (!effectiveShares || !selectedStock?.navPrice) return null;
    const n = Number(effectiveShares);
    return Number.isFinite(n) && n > 0 ? n * selectedStock.navPrice : null;
  }, [effectiveShares, selectedStock]);

  const provider = detectProvider(target, providerPick);
  const display = providerDisplay({ provider, handle: target });
  const compact = targetFocused && !looksLikeAddress(target) ? null : compactTarget(target);

  // Debounced recipient resolution
  useEffect(() => {
    const raw = target.trim();
    setResolveError("");
    setResolved(null);
    if (!raw) {
      setResolving(false);
      return;
    }

    if (isAddress(raw)) {
      const addr = getAddress(raw);
      setResolved({
        kind: "address",
        address: addr,
        label: shortAddress(addr),
        self: Boolean(activeWallet && activeWallet.toLowerCase() === addr.toLowerCase()),
      });
      setResolving(false);
      return;
    }

    const timer = setTimeout(async () => {
      setResolving(true);
      try {
        const res = await fetch("/api/base/stocks/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider, query: raw }),
        });
        const data = await res.json();
        if (!res.ok) {
          setResolveError(data.error ?? "Could not resolve handle.");
          setResolved(null);
        } else {
          setResolved(data as ResolvedRecipient);
        }
      } catch {
        setResolveError("Could not resolve recipient.");
      } finally {
        setResolving(false);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [target, provider, activeWallet]);

  // Live onchain B20 preflight (simulateContract + balance + ETH gas) — only in send mode
  useEffect(() => {
    preflightAbort.current?.abort();
    if (direction === "ask" || !selectedStock || !activeWallet || !resolved || resolved.self || !effectiveShares) {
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
          to: resolved.address,
          shares: effectiveShares,
        };
        if (useMaxRaw && selectedHolding) payload.rawAmount = selectedHolding.rawBalance;
        const res = await fetch("/api/base/stocks/preflight", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok || data.ok === false) {
          setPreflight({ status: "error", message: data.message ?? data.error ?? "Preflight failed." });
        } else {
          setPreflight({ status: "ok", rawUnits: data.rawUnits });
        }
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setPreflight({ status: "idle" });
      }
    }, 360);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [selectedStock, activeWallet, resolved, effectiveShares, useMaxRaw, selectedHolding]);

  function selectStock(stock: TokenizedStockRecord) {
    setSelectedAddress(stock.contractAddress);
    setUseMaxRaw(false);
    setError("");
    setPickerOpen(false);
    if (stockTokenRef.current && !reduced()) {
      gsap.fromTo(stockTokenRef.current, { y: 6, autoAlpha: 0.4 }, { y: 0, autoAlpha: 1, duration: 0.36, ease: "expo.out" });
    }
  }

  function fillMax() {
    if (!selectedHolding || !selectedStock) return;
    setUseMaxRaw(true);
    if (unit === "shares") {
      setAmount(selectedHolding.uiBalance);
    } else if (selectedStock.navPrice) {
      setAmount((Number(selectedHolding.uiBalance) * selectedStock.navPrice).toFixed(2));
    }
  }

  async function commitStockSend() {
    if (!selectedStock || !resolved || !effectiveShares || !activeWallet || busy) return;
    if (resolved.self) {
      setError("You can't send stock to your own wallet.");
      return;
    }
    if (!eligible) {
      setEligibilityOpen(true);
      return;
    }

    setBusy(true);
    setError("");

    try {
      let txHash = "";
      let explorerUrl = "";
      const isEscrow = resolved.kind === "escrow";

      if (isEscrow) {
        const escrowProvider = resolved.provider ?? provider;
        const escrowHandle = resolved.handle ?? target.trim().replace(/^@+/, "");

        if (signer === "social") {
          const body: Record<string, unknown> = {
            tokenAddress: selectedStock.contractAddress,
            provider: escrowProvider,
            handle: escrowHandle,
            shares: effectiveShares,
          };
          if (useMaxRaw && selectedHolding) body.rawAmount = selectedHolding.rawBalance;
          else if (preflight.status === "ok") body.rawAmount = preflight.rawUnits;

          const res = await walletPost("/api/base/stocks/escrow/deposit", body);
          if (!res.ok) throw new Error(payErrorMessage(res.error));
          txHash = String(res.data.txHash ?? "");
          explorerUrl = String(res.data.explorerUrl ?? baseTxUrl(txHash));
          if (res.data.warning) setError(String(res.data.warning));
        } else if (signer === "wallet") {
          const walletClient = await baseWalletClient();
          const rawUnits =
            useMaxRaw && selectedHolding
              ? BigInt(selectedHolding.rawBalance)
              : preflight.status === "ok"
                ? BigInt(preflight.rawUnits)
                : parseUnits(effectiveShares, selectedStock.decimals);
          const escrowAddr = resolved.escrowAddress ?? BASE_STOCK_ESCROW_ADDRESS;

          const approveHash = await walletClient.writeContract({
            address: selectedStock.contractAddress,
            abi: erc20Abi,
            functionName: "approve",
            args: [escrowAddr, rawUnits],
            chain: BASE.chain,
            account: getAddress(activeWallet),
          });
          await waitForTransactionReceipt(wagmiConfig, { chainId: BASE.chainId, hash: approveHash });

          const depositHash = await walletClient.writeContract({
            address: escrowAddr,
            abi: STOCK_HANDLE_ESCROW_ABI,
            functionName: "deposit",
            args: [selectedStock.contractAddress, handleHash(escrowProvider, escrowHandle), rawUnits],
            chain: BASE.chain,
            account: getAddress(activeWallet),
          });
          const depReceipt = await waitForTransactionReceipt(wagmiConfig, {
            chainId: BASE.chainId,
            hash: depositHash,
          });
          if (depReceipt.status === "reverted") {
            throw new Error("Escrow deposit reverted on Base — check balance and B20 policy.");
          }

          await fetch("/api/base/stocks/escrow/record", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txHash: depositHash, provider: escrowProvider, handle: escrowHandle }),
          }).catch(() => {});

          txHash = depositHash;
          explorerUrl = baseTxUrl(depositHash);
        } else {
          throw new Error("Sign in or connect a wallet to escrow tokenized stocks.");
        }
      } else if (signer === "social") {
        const body: Record<string, unknown> = {
          tokenAddress: selectedStock.contractAddress,
          to: resolved.address,
          shares: effectiveShares,
        };
        if (useMaxRaw && selectedHolding) body.rawAmount = selectedHolding.rawBalance;
        else if (preflight.status === "ok") body.rawAmount = preflight.rawUnits;

        const res = await walletPost("/api/base/stocks/send", body);
        if (!res.ok) throw new Error(payErrorMessage(res.error));
        txHash = String(res.data.txHash ?? res.data.txId ?? "");
        explorerUrl = String(res.data.explorerUrl ?? baseTxUrl(txHash));
      } else if (signer === "wallet") {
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
          args: [resolved.address, rawUnits],
          chain: BASE.chain,
          account: getAddress(activeWallet),
        });
        const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId: BASE.chainId, hash });
        if (receipt.status === "reverted") {
          throw new Error("Transfer reverted on Base — check B20 compliance policy and balance.");
        }
        await fetch("/api/base/stocks/record", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash: hash }),
        }).catch(() => {});
        txHash = hash;
        explorerUrl = baseTxUrl(hash);
      } else {
        throw new Error("Sign in or connect a wallet to send tokenized stocks.");
      }

      if (!isEscrow) {
        setRecentTxs((prev) => [
          {
            id: `${txHash}-${Date.now()}`,
            symbol: selectedStock.symbol,
            iconUrl: selectedStock.iconUrl,
            underlyingTicker: selectedStock.underlyingTicker,
            shares: effectiveShares,
            recipientLabel: resolved.label,
            txUrl: explorerUrl,
            txHash,
            usdValue: estimatedUsd,
          },
          ...prev,
        ]);
      }

      if (!reduced()) {
        try {
          void confetti({
            colors: ["#2775ca", "#3ee6d6", "#17a56b"],
            origin: { y: 0.5 },
            particleCount: 110,
            spread: 68,
            startVelocity: 36,
          });
        } catch {
          // ignore confetti errors
        }
      }

      setAmount("");
      setUseMaxRaw(false);
      void fetchCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transfer failed on Base.");
    } finally {
      setBusy(false);
    }
  }

  async function handleFaucetMint() {
    if (!selectedStock?.isTestnetMock || !activeWallet || fauceting) return;
    setFauceting(true);
    setError("");
    try {
      const res = await fetch("/api/base/stocks/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tokenAddress: selectedStock.contractAddress, to: activeWallet }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not mint test shares.");
      void fetchCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mint test shares.");
    } finally {
      setFauceting(false);
    }
  }

  function toggleDirection() {
    setDirection((d) => (d === "send" ? "ask" : "send"));
    setError("");
    setUseMaxRaw(false);
    if (verbRef.current && !reduced()) {
      gsap.fromTo(verbRef.current, { y: 5, autoAlpha: 0.35 }, { y: 0, autoAlpha: 1, duration: 0.32, ease: "expo.out" });
    }
  }

  async function commitStockAsk() {
    if (!selectedStock || !target.trim() || !effectiveShares || !activeWallet || busy) return;
    if (resolved?.self) {
      setError("You can't ask yourself for stocks.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/base/stocks/asks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tokenAddress: selectedStock.contractAddress,
          shares: effectiveShares,
          provider,
          target: target.trim(),
          requesterAddress: activeWallet,
          note: note.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not send stock request.");

      setAmount("");
      setNote("");
      setTarget("");
      setUseMaxRaw(false);
      void fetchCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send stock request.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit() {
    if (direction === "ask") return commitStockAsk();
    return commitStockSend();
  }

  async function handlePayAsk(ask: EnrichedStockAsk) {
    if (!activeWallet || payingAskId) return;
    if (!eligible) {
      setEligibilityOpen(true);
      return;
    }
    setPayingAskId(ask.id);
    setError("");
    try {
      let txHash = "";
      if (signer === "social") {
        const res = await walletPost("/api/base/stocks/send", {
          tokenAddress: ask.token_address,
          to: ask.requester_address,
          shares: ask.ui_shares,
        });
        if (!res.ok) throw new Error(payErrorMessage(res.error));
        txHash = String(res.data.txHash ?? res.data.txId ?? "");
      } else if (signer === "wallet") {
        const stock = catalog?.stocks.find(
          (s) => s.contractAddress.toLowerCase() === ask.token_address.toLowerCase(),
        );
        const decimals = stock?.decimals ?? 8;
        const rawUnits = parseUnits(ask.ui_shares, decimals);
        const walletClient = await baseWalletClient();
        const hash = await walletClient.writeContract({
          address: getAddress(ask.token_address),
          abi: B20_STOCK_ABI,
          functionName: "transfer",
          args: [getAddress(ask.requester_address), rawUnits],
          chain: BASE.chain,
          account: getAddress(activeWallet),
        });
        const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId: BASE.chainId, hash });
        if (receipt.status === "reverted") {
          throw new Error("Transfer reverted on Base — check balance and B20 policy.");
        }
        await fetch("/api/base/stocks/record", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash: hash }),
        }).catch(() => {});
        txHash = hash;
      } else {
        throw new Error("Sign in or connect a wallet to pay this stock request.");
      }

      if (txHash) {
        await fetch("/api/base/stocks/asks", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: ask.id, action: "paid", txHash }),
        }).catch(() => {});
      }

      setIncomingAsks((prev) => prev.filter((a) => a.id !== ask.id));
      if (!reduced()) {
        try {
          void confetti({
            colors: ["#2775ca", "#3ee6d6", "#17a56b"],
            origin: { y: 0.5 },
            particleCount: 110,
            spread: 68,
            startVelocity: 36,
          });
        } catch {
          // ignore
        }
      }
      void fetchCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not pay stock request.");
    } finally {
      setPayingAskId(null);
    }
  }

  async function handleCancelAsk(ask: EnrichedStockAsk) {
    if (cancellingAskId) return;
    setCancellingAskId(ask.id);
    setError("");
    try {
      const res = await fetch("/api/base/stocks/asks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: ask.id, action: "cancel", wallet: activeWallet }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not cancel stock request.");
      setIncomingAsks((prev) => prev.filter((a) => a.id !== ask.id));
      setOutgoingAsks((prev) => prev.filter((a) => a.id !== ask.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel stock request.");
    } finally {
      setCancellingAskId(null);
    }
  }

  async function handleReclaimEscrow(dep: OpenStockEscrow) {
    if (!activeWallet || reclaimingId) return;
    setReclaimingId(dep.deposit_id);
    setError("");
    try {
      if (signer === "social") {
        const res = await walletPost("/api/base/stocks/escrow/reclaim", {
          escrowAddress: dep.escrow_address,
          depositId: dep.deposit_id,
        });
        if (!res.ok) {
          if (res.status === 404) {
            // Already reclaimed or released onchain — drop from UI immediately.
            setCatalog((prev) =>
              prev?.escrow
                ? {
                    ...prev,
                    escrow: {
                      ...prev.escrow,
                      openDeposits: prev.escrow.openDeposits.filter(
                        (d) =>
                          !(
                            d.escrow_address.toLowerCase() === dep.escrow_address.toLowerCase() &&
                            d.deposit_id === dep.deposit_id
                          ),
                      ),
                    },
                  }
                : prev,
            );
            void fetchCatalog();
            return;
          }
          throw new Error(payErrorMessage(res.error));
        }
      } else if (signer === "wallet") {
        const walletClient = await baseWalletClient();
        const hash = await walletClient.writeContract({
          address: getAddress(dep.escrow_address),
          abi: STOCK_HANDLE_ESCROW_ABI,
          functionName: "reclaim",
          args: [BigInt(dep.deposit_id)],
          chain: BASE.chain,
          account: getAddress(activeWallet),
        });
        const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId: BASE.chainId, hash });
        if (receipt.status === "reverted") throw new Error("Reclaim reverted on Base.");

        await fetch("/api/base/stocks/escrow/reclaim/record", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            escrowAddress: dep.escrow_address,
            depositId: dep.deposit_id,
            txHash: hash,
          }),
        }).catch(() => {});
      }

      // Optimistically remove the reclaimed deposit so the button disappears immediately.
      setCatalog((prev) =>
        prev?.escrow
          ? {
              ...prev,
              escrow: {
                ...prev.escrow,
                openDeposits: prev.escrow.openDeposits.filter(
                  (d) =>
                    !(
                      d.escrow_address.toLowerCase() === dep.escrow_address.toLowerCase() &&
                      d.deposit_id === dep.deposit_id
                    ),
                ),
              },
            }
          : prev,
      );
      void fetchCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reclaim escrowed stock.");
    } finally {
      setReclaimingId(null);
    }
  }

  const mark =
    !target.trim() || (provider === "x" && display.avatarSrc) ? null : provider === "discord" ? (
      <svg className="iou-mark" fill="#5865f2" role="img" aria-label="Discord" viewBox="0 0 127.14 96.36">
        <path d={DISCORD_PATH} />
      </svg>
    ) : provider === "email" ? (
      <Mail aria-label="Email" className="iou-mark" role="img" strokeWidth={1.25} />
    ) : provider === "wallet" ? (
      <Wallet aria-label="Wallet" className="iou-mark" role="img" strokeWidth={1.25} />
    ) : null;

  const ready =
    direction === "ask"
      ? Boolean(selectedStock) &&
        Boolean(target.trim()) &&
        !resolved?.self &&
        Boolean(effectiveShares) &&
        Boolean(activeWallet)
      : Boolean(selectedStock) &&
        !selectedStock?.transferPaused &&
        Boolean(resolved) &&
        !resolved?.self &&
        Boolean(effectiveShares) &&
        preflight.status !== "error" &&
        preflight.status !== "checking";

  const recentTxHashes = useMemo(
    () => new Set(recentTxs.map((tx) => tx.txHash.toLowerCase())),
    [recentTxs],
  );
  const visibleActivity = useMemo(
    () => activity.filter((a) => !a.txHash || !recentTxHashes.has(a.txHash.toLowerCase())),
    [activity, recentTxHashes],
  );

  const ethZero = catalog?.ethBalance !== null && catalog?.ethBalance !== undefined && Number(catalog.ethBalance) === 0;
  const activeError = error || resolveError || (preflight.status === "error" ? preflight.message : "");

  return (
    <>
      <div className="iou-composer" data-revealed={revealed === null ? undefined : revealed}>
        {/* ── The Sentence: "Send @alice 1.5 [logo TSLAc]" / "Ask @alice for 1.5 [logo TSLAc]" ── */}
        <div className="iou-sentence" data-reveal>
          <button
            ref={verbRef}
            type="button"
            aria-label={`Direction: ${direction === "send" ? "send stocks" : "ask for stocks"}. Tap to flip.`}
            aria-pressed={direction === "ask"}
            className="iou-verb"
            onClick={toggleDirection}
          >
            {direction === "send" ? "Send" : "Ask"}
          </button>

          <span className="iou-who">
            {mark}
            {provider === "x" && display.avatarSrc && target.trim() ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                alt=""
                className="iou-avatar"
                data-loaded="false"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  img.dataset.loaded = "true";
                  if (!reduced()) gsap.from(img, { scale: 0.4, autoAlpha: 0, duration: 0.36, ease: "back.out(1.8)" });
                }}
                src={display.avatarSrc}
              />
            ) : null}
            {display.prefix ? <span className="iou-static">{display.prefix}</span> : null}
            <span className="iou-slot" data-compact={compact ? "" : undefined}>
              <span aria-hidden className="iou-mirror">
                {compact || target || "someone"}
              </span>
              {compact ? (
                <span aria-hidden className="iou-compact">
                  {compact}
                </span>
              ) : null}
              <input
                aria-label="Recipient — a Splitsy handle or Base 0x address"
                autoComplete="off"
                className="iou-field"
                onBlur={() => setTargetFocused(false)}
                onChange={(e) => setTarget(e.target.value.replace(/^@/, ""))}
                onFocus={() => setTargetFocused(true)}
                onKeyDown={(e) => e.key === "Enter" && void handleCommit()}
                placeholder="someone"
                spellCheck={false}
                value={target}
              />
            </span>
          </span>

          {direction === "ask" ? <span className="iou-static">for</span> : null}

          <span className="iou-money" data-filled={amount !== ""}>
            {unit === "usd" ? <span className="iou-currency">$</span> : null}
            <span className="iou-slot">
              <span aria-hidden className="iou-mirror iou-amount">
                {amount || "0.00"}
              </span>
              <input
                aria-label={unit === "usd" ? "USD value" : "Share quantity"}
                autoComplete="off"
                className="iou-field iou-amount"
                inputMode="decimal"
                onChange={(e) => {
                  if (typableAmount(e.target.value)) {
                    setUseMaxRaw(false);
                    setAmount(e.target.value);
                  }
                }}
                onKeyDown={(e) => e.key === "Enter" && void handleCommit()}
                placeholder="0.00"
                value={amount}
              />
            </span>
          </span>

          <button
            ref={stockTokenRef}
            type="button"
            aria-expanded={pickerOpen}
            aria-label="Choose tokenized stock"
            className="iou-verb iou-stock-token"
            onClick={() => setPickerOpen((o) => !o)}
          >
            {selectedStock ? (
              <>
                <InlineStockLogo
                  symbol={selectedStock.symbol}
                  underlyingTicker={selectedStock.underlyingTicker}
                  iconUrl={selectedStock.iconUrl}
                  className="iou-stock-logo"
                />
                <span>{selectedStock.symbol}</span>
                <ChevronDown className="iou-stock-chevron" size={24} strokeWidth={1.5} />
              </>
            ) : (
              <span>{loadingCatalog ? "loading…" : "stock"}</span>
            )}
          </button>
        </div>

        <div className="iou-rule" ref={ruleRef} />

        {direction === "ask" ? (
          <div className="iou-note-wrap" data-reveal>
            <input
              aria-label="What for (optional)"
              autoComplete="off"
              className="iou-note"
              maxLength={140}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleCommit()}
              placeholder="for what? (optional)"
              value={note}
            />
          </div>
        ) : null}

        {/* ── Quiet Editorial Readout under the Rule ───────────────────────── */}
        <div className="iou-stock-readout" data-reveal>
          {selectedStock ? (
            <>
              <span>{selectedStock.name}</span>
              {estimatedUsd !== null && unit === "shares" ? (
                <span>· ≈ {formatUsd(estimatedUsd)}</span>
              ) : effectiveShares && unit === "usd" ? (
                <span>
                  · ≈ {formatShares(effectiveShares, 6)} {selectedStock.symbol}
                </span>
              ) : selectedStock.navPrice !== null ? (
                <span>· {formatUsd(selectedStock.navPrice)} nav</span>
              ) : null}
              {Math.abs(selectedStock.multiplier - 1) > 0.00005 ? (
                <span title="ERC-8056 UI share multiplier (splits & dividends)">
                  · {selectedStock.multiplier.toFixed(4)}×
                </span>
              ) : null}
              {resolving ? (
                <span>· resolving handle…</span>
              ) : resolved?.kind === "escrow" ? (
                <span>· held in {BASE_LABEL.toLowerCase()} escrow until {resolved.label} signs in</span>
              ) : preflight.status === "checking" ? (
                <span>· simulating b20 policy on {BASE_LABEL.toLowerCase()}…</span>
              ) : preflight.status === "ok" ? (
                <span className="iou-stock-status-ok">· verified on {BASE_LABEL.toLowerCase()}</span>
              ) : BASE.network === "testnet" ? (
                <span>
                  · {selectedStock.isTestnetMock ? `test b20 on ${BASE_LABEL.toLowerCase()}` : `preview on ${BASE_LABEL.toLowerCase()}`}
                </span>
              ) : null}
            </>
          ) : (
            <span>coinbase b20 tokenized stocks on {BASE_LABEL.toLowerCase()}</span>
          )}
        </div>

        {/* ── Expandable Editorial Stock Picker Sheet ──────────────────────── */}
        {pickerOpen ? (
          <div className="iou-stock-picker" ref={pickerRef}>
            <div className="iou-stock-picker-head">
              <input
                type="text"
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="search ticker, company, or 0x contract…"
                className="iou-stock-search"
              />
              <div className="iou-stock-filters">
                {(
                  [
                    { id: "all", label: "all" },
                    { id: "holdings", label: `held (${heldStocks.length})` },
                    { id: "equities", label: "stocks" },
                    { id: "etfs", label: "etfs" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className="iou-provider"
                    data-active={filter === f.id}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="iou-stock-list">
              {filteredStocks.length === 0 ? (
                <p className="iou-empty">No matching tokenized stocks.</p>
              ) : (
                filteredStocks.slice(0, 60).map((stock) => {
                  const holding = catalog?.holdings[stock.contractAddress.toLowerCase()];
                  const selected =
                    selectedStock?.contractAddress.toLowerCase() === stock.contractAddress.toLowerCase();
                  return (
                    <button
                      key={stock.contractAddress}
                      data-stock-opt
                      data-selected={selected}
                      type="button"
                      className="iou-stock-option"
                      onClick={() => selectStock(stock)}
                    >
                      <span className="iou-stock-option-left">
                        <InlineStockLogo
                          symbol={stock.symbol}
                          underlyingTicker={stock.underlyingTicker}
                          iconUrl={stock.iconUrl}
                          className="iou-stock-option-logo"
                        />
                        <span className="iou-stock-option-title">
                          <span className="iou-stock-option-sym">{stock.symbol}</span>
                          <span className="iou-stock-option-name">{stock.name}</span>
                        </span>
                      </span>
                      <span className="iou-stock-option-right">
                        {Math.abs(stock.multiplier - 1) > 0.00005 ? (
                          <span className="iou-stock-mult">{stock.multiplier.toFixed(4)}×</span>
                        ) : null}
                        {holding ? (
                          <span className="iou-stock-option-bal">
                            {formatShares(holding.uiBalance)} sh
                          </span>
                        ) : null}
                        {stock.navPrice !== null ? (
                          <span className="iou-stock-option-price">{formatUsd(stock.navPrice)}</span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : null}

        {/* ── Quiet Borderless Meta Rail ───────────────────────────────────── */}
        <div className="iou-meta" data-reveal>
          {activeError ? (
            <p className="iou-error" role="status">
              {activeError}
            </p>
          ) : null}

          {target.trim() && !looksLikeEmail(target) && !looksLikeAddress(target) ? (
            <button
              className="iou-provider"
              onClick={() => setProviderPick(nextProvider(provider))}
              type="button"
            >
              on {provider}
            </button>
          ) : null}

          {selectedStock?.navPrice ? (
            <button
              className="iou-provider"
              onClick={() => {
                setUnit((u) => (u === "shares" ? "usd" : "shares"));
                setAmount("");
                setUseMaxRaw(false);
              }}
              type="button"
            >
              in {unit}
            </button>
          ) : null}

          {direction === "send" && selectedHolding ? (
            <button className="iou-provider" onClick={fillMax} type="button">
              max ({formatShares(selectedHolding.uiBalance)})
            </button>
          ) : null}

          {BASE.network === "testnet" && selectedStock?.isTestnetMock && activeWallet ? (
            <button
              className="iou-provider"
              disabled={fauceting}
              onClick={() => void handleFaucetMint()}
              type="button"
            >
              {fauceting ? "minting…" : `mint 10 test ${selectedStock.symbol}`}
            </button>
          ) : null}

          <button
            className="iou-provider iou-stock-elig-trigger"
            data-active={eligible}
            data-attention={!eligible ? "true" : undefined}
            onClick={() => setEligibilityOpen(true)}
            type="button"
            title="Coinbase Tokenized Stocks (B20) are available only to eligible non-US jurisdictions"
          >
            {eligible ? "non-us eligible ✓" : "confirm non-us eligibility"}
          </button>

          {ethZero && activeWallet ? (
            <span className="iou-provider" style={{ cursor: "default", color: "var(--warning-text)" }}>
              0 eth gas on {BASE_LABEL.toLowerCase()}
            </span>
          ) : null}

          {signer ? (
            <button
              className="iou-provider"
              disabled={!bothIdentities}
              onClick={() => onChoosePreferred(signer === "social" ? "wallet" : "social")}
              type="button"
            >
              as {signerLabel}
            </button>
          ) : (
            <div className="iou-connect-row">
              <ConnectButton.Custom>
                {({ openConnectModal }) => (
                  <button className="iou-provider" onClick={openConnectModal} type="button">
                    connect a wallet
                  </button>
                )}
              </ConnectButton.Custom>
              <div className="iou-social-expand">
                <button
                  aria-expanded={socialOpen}
                  className="iou-provider"
                  onClick={() => setSocialOpen((o) => !o)}
                  type="button"
                >
                  sign in socially
                </button>
                {socialOpen && (
                  <div className="iou-social-options">
                    <a href="/api/auth/twitter?returnTo=/app" className="settle-trigger">X</a>
                    <a href="/api/auth/discord?returnTo=/app" className="settle-trigger">Discord</a>
                    <a href="/api/auth/google?returnTo=/app" className="settle-trigger">Google</a>
                    <Link href="/signin/email" className="settle-trigger">Email</Link>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <button
          className="settle-action"
          data-reveal
          disabled={busy || !ready}
          onClick={() => void handleCommit()}
          type="button"
        >
          {busy
            ? "…"
            : direction === "ask"
              ? "send the ask"
              : `${resolved?.kind === "escrow" ? "escrow" : "send"} ${selectedStock?.symbol ?? "stock"}`}{" "}
          ›
        </button>
      </div>

      {/* ── Editorial Holdings, Requests & Recent Stock Transfers Ledger ───── */}
      <div className="iou-ledger">
        {incomingAsks.length > 0 || outgoingAsks.length > 0 ? (
          <>
            <div className="iou-ledger-head">
              <span>stock requests</span>
              <span>
                {incomingAsks.length + outgoingAsks.length}{" "}
                {incomingAsks.length + outgoingAsks.length === 1 ? "open" : "open"}
              </span>
            </div>

            {incomingAsks.map((ask) => {
              const reqDisplay =
                ask.requester_handle && ask.requester_provider
                  ? providerDisplay({
                      provider: ask.requester_provider as IdentityProvider,
                      handle: ask.requester_handle,
                      avatarUrl: ask.requester_avatar_url,
                    })
                  : null;
              return (
                <div className="iou-row" data-state="open" key={ask.id}>
                  <span className="iou-row-recall" style={{ cursor: "default" }}>
                    <InlineStockLogo
                      symbol={ask.token_symbol}
                      underlyingTicker={ask.underlyingTicker}
                      iconUrl={ask.iconUrl}
                      className="iou-stock-row-logo"
                    />
                    {reqDisplay ? (
                      <span className="iou-stock-cp">
                        <ProviderIcon provider={reqDisplay.provider} size={13} />
                        {reqDisplay.prefix}
                        {reqDisplay.label}
                      </span>
                    ) : (
                      shortAddress(ask.requester_address)
                    )}{" "}
                    asked for {formatShares(ask.ui_shares, 6)} {ask.token_symbol}
                    {ask.note ? <span className="iou-row-note"> · {ask.note}</span> : null}
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.75rem" }}>
                    <button
                      className="iou-provider"
                      data-active="true"
                      disabled={payingAskId === ask.id}
                      onClick={() => void handlePayAsk(ask)}
                      type="button"
                    >
                      {payingAskId === ask.id ? "paying…" : "pay ›"}
                    </button>
                    <button
                      className="iou-provider"
                      disabled={cancellingAskId === ask.id}
                      onClick={() => void handleCancelAsk(ask)}
                      type="button"
                    >
                      {cancellingAskId === ask.id ? "…" : "decline"}
                    </button>
                  </span>
                </div>
              );
            })}

            {outgoingAsks.map((ask) => {
              const targetDisplay =
                ask.target_provider !== "wallet"
                  ? providerDisplay({
                      provider: ask.target_provider as IdentityProvider,
                      handle: ask.target_handle,
                    })
                  : null;
              return (
                <div className="iou-row" data-state="escrowed" key={ask.id}>
                  <span className="iou-row-recall" style={{ cursor: "default" }}>
                    <InlineStockLogo
                      symbol={ask.token_symbol}
                      underlyingTicker={ask.underlyingTicker}
                      iconUrl={ask.iconUrl}
                      className="iou-stock-row-logo"
                    />
                    Asked{" "}
                    {targetDisplay ? (
                      <span className="iou-stock-cp">
                        <ProviderIcon provider={targetDisplay.provider} size={13} />
                        {targetDisplay.prefix}
                        {targetDisplay.label}
                      </span>
                    ) : (
                      shortAddress(ask.target_handle)
                    )}{" "}
                    for {formatShares(ask.ui_shares, 6)} {ask.token_symbol}
                    <span className="iou-row-note">
                      {ask.note ? ` · ${ask.note}` : ""} · waiting
                    </span>
                  </span>
                  <button
                    className="iou-provider"
                    disabled={cancellingAskId === ask.id}
                    onClick={() => void handleCancelAsk(ask)}
                    type="button"
                  >
                    {cancellingAskId === ask.id ? "…" : "cancel"}
                  </button>
                </div>
              );
            })}
          </>
        ) : null}

        <div
          className={`iou-ledger-head${incomingAsks.length > 0 || outgoingAsks.length > 0 ? " iou-stock-activity-head" : ""}`}
        >
          <span className="iou-ledger-left">
            <span>{BASE_LABEL.toLowerCase()} holdings</span>
            <button
              className="iou-archive-toggle"
              onClick={() => setPickerOpen((o) => !o)}
              type="button"
            >
              <span>{pickerOpen ? "close catalog" : `browse ${catalog?.stocks.length ?? 0} stocks`}</span>
            </button>
          </span>
          <span>
            {heldStocks.length === 0
              ? "none held"
              : `${heldStocks.length} ${heldStocks.length === 1 ? "position" : "positions"} · ${formatUsd(totalPortfolioUsd)}`}
          </span>
        </div>

        {(catalog?.escrow?.openDeposits ?? []).map((dep) => {
          const label = dep.provider === "email" ? dep.handle : `@${dep.handle}`;
          const matchedStock = catalog?.stocks.find(
            (s) => s.contractAddress.toLowerCase() === dep.token_address.toLowerCase(),
          );
          return (
            <div className="iou-row" data-state="escrowed" key={`${dep.escrow_address}-${dep.deposit_id}`}>
              <span className="iou-row-recall" style={{ cursor: "default" }}>
                <InlineStockLogo
                  symbol={dep.token_symbol}
                  underlyingTicker={matchedStock?.underlyingTicker ?? dep.token_symbol}
                  iconUrl={matchedStock?.iconUrl ?? null}
                  className="iou-stock-row-logo"
                />
                {formatShares(dep.ui_shares, 4)} {dep.token_symbol}
                <span className="iou-row-note"> · waiting for {label}</span>
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.75rem" }}>
                {dep.tx_hash ? (
                  <a className="iou-row-tx" href={baseTxUrl(dep.tx_hash)} rel="noreferrer" target="_blank">
                    {shortAddress(dep.tx_hash)}
                    <ExternalLink size={11} />
                  </a>
                ) : null}
                <button
                  className="iou-provider"
                  disabled={reclaimingId === dep.deposit_id}
                  onClick={() => void handleReclaimEscrow(dep)}
                  type="button"
                >
                  {reclaimingId === dep.deposit_id ? "…" : "reclaim"}
                </button>
              </span>
            </div>
          );
        })}

        {recentTxs.map((tx) => (
          <div className="iou-row" data-state="settled" key={tx.id}>
            <span className="iou-row-recall" style={{ cursor: "default" }}>
              <InlineStockLogo
                symbol={tx.symbol}
                underlyingTicker={tx.underlyingTicker}
                iconUrl={tx.iconUrl}
                className="iou-stock-row-logo"
              />
              Sent {formatShares(tx.shares, 6)} {tx.symbol} to {tx.recipientLabel}
            </span>
            <a className="iou-row-tx" href={tx.txUrl} rel="noreferrer" target="_blank">
              {shortAddress(tx.txHash)}
              <ExternalLink size={11} />
            </a>
            <span className="iou-row-amount">
              {tx.usdValue !== null ? formatUsd(tx.usdValue) : `${formatShares(tx.shares)} sh`}
            </span>
          </div>
        ))}

        {heldStocks.length === 0 &&
        recentTxs.length === 0 &&
        visibleActivity.length === 0 &&
        (catalog?.escrow?.openDeposits?.length ?? 0) === 0 ? (
          <p className="iou-empty">
            No tokenized stock balances on {BASE_LABEL} yet. Click {selectedStock?.symbol ?? "the ticker"} above to
            browse Coinbase B20 stocks.
          </p>
        ) : (
          heldStocks.map((stock) => {
            const holding = catalog!.holdings[stock.contractAddress.toLowerCase()];
            return (
              <div className="iou-row" key={stock.contractAddress}>
                <button
                  className="iou-row-recall"
                  onClick={() => selectStock(stock)}
                  type="button"
                >
                  <InlineStockLogo
                    symbol={stock.symbol}
                    underlyingTicker={stock.underlyingTicker}
                    iconUrl={stock.iconUrl}
                    className="iou-stock-row-logo"
                  />
                  {stock.symbol}
                  <span className="iou-row-note">
                    {" "}
                    · {stock.name} · {formatShares(holding.uiBalance)} shares
                  </span>
                </button>
                <span className="iou-row-amount">
                  {holding.usdValue !== null ? formatUsd(holding.usdValue) : `${formatShares(holding.uiBalance)} sh`}
                </span>
              </div>
            );
          })
        )}

        {visibleActivity.length > 0 ? (
          <>
            <div className="iou-ledger-head iou-stock-activity-head">
              <span>recent {BASE_LABEL.toLowerCase()} transfers</span>
              <span>
                {visibleActivity.length} {visibleActivity.length === 1 ? "transfer" : "transfers"}
              </span>
            </div>
            {visibleActivity.map((item) => {
              const inbound = item.direction === "in";
              const cp = item.counterparty;
              const cpDisplay =
                cp.handle && cp.provider
                  ? providerDisplay({ provider: cp.provider, handle: cp.handle, avatarUrl: cp.avatarUrl })
                  : null;
              return (
                <div
                  className="iou-row"
                  data-state={item.source === "escrow-pending" ? "escrowed" : "settled"}
                  key={item.id}
                >
                  <span className="iou-row-recall" style={{ cursor: "default" }}>
                    <InlineStockLogo
                      symbol={item.symbol}
                      underlyingTicker={item.underlyingTicker}
                      iconUrl={item.iconUrl}
                      className="iou-stock-row-logo"
                    />
                    <span className={inbound ? "iou-stock-status-ok" : undefined}>
                      {item.source === "escrow-pending" && inbound
                        ? "Escrowed"
                        : inbound
                          ? "Received"
                          : "Sent"}
                    </span>{" "}
                    {formatShares(item.uiShares, 6)} {item.symbol} {inbound ? "from" : "to"}{" "}
                    {cpDisplay ? (
                      <span className="iou-stock-cp">
                        <ProviderIcon provider={cpDisplay.provider} size={13} />
                        {cpDisplay.prefix}
                        {cpDisplay.label}
                      </span>
                    ) : (
                      shortAddress(cp.address)
                    )}
                    <span className="iou-row-note">
                      {item.source === "escrow-released" ? " · via escrow" : ""}
                      {item.timestamp ? ` · ${new Date(item.timestamp).toLocaleDateString()}` : ""}
                    </span>
                  </span>
                  {item.explorerUrl && item.txHash ? (
                    <a className="iou-row-tx" href={item.explorerUrl} rel="noreferrer" target="_blank">
                      {shortAddress(item.txHash)}
                      <ExternalLink size={11} />
                    </a>
                  ) : null}
                  <span className="iou-row-amount">
                    {item.usdValue !== null
                      ? formatUsd(item.usdValue)
                      : `${formatShares(item.uiShares)} sh`}
                  </span>
                </div>
              );
            })}
          </>
        ) : null}
      </div>

      {/* ── Non-US Eligibility Confirmation Popup (matches .flow-panel style) ── */}
      <Dialog.Root open={eligibilityOpen} onOpenChange={setEligibilityOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="flow-backdrop" />
          <Dialog.Content
            aria-describedby="stock-elig-desc"
            className="flow-panel iou-stock-elig-panel"
          >
            <div className="bill-poster-head">
              <span className="settle-label">Eligibility · {BASE_LABEL} B20</span>
              <Dialog.Close aria-label="Close" className="welcome-close">
                ✕
              </Dialog.Close>
            </div>
            <Dialog.Title className="flow-title">
              {eligible ? "Non-US eligibility confirmed." : "Non-US eligibility required."}
            </Dialog.Title>
            <Dialog.Description className="bill-poster-note" id="stock-elig-desc">
              Coinbase Tokenized Stocks (B20 / ERC-8056) on {BASE_LABEL} are restricted to eligible
              non-US jurisdictions. Confirm before sending or escrowing shares.
            </Dialog.Description>

            <ul className="iou-stock-elig-list">
              <li>
                You are not a U.S. person and are not located in the United States or any restricted
                jurisdiction.
              </li>
              <li>
                Transfers are subject to Coinbase B20 onchain compliance policies on {BASE_LABEL}.
              </li>
            </ul>

            <div className="bill-poster-foot flow-foot iou-stock-elig-foot">
              {eligible ? (
                <>
                  <button
                    className="iou-provider bill-toggle"
                    onClick={revokeEligibility}
                    type="button"
                  >
                    Revoke confirmation
                  </button>
                  <button
                    className="settle-action iou-stock-elig-confirm"
                    onClick={() => setEligibilityOpen(false)}
                    type="button"
                  >
                    done ›
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="iou-provider bill-toggle"
                    onClick={() => setEligibilityOpen(false)}
                    type="button"
                  >
                    Not now
                  </button>
                  <button
                    className="settle-action iou-stock-elig-confirm"
                    onClick={confirmEligibility}
                    type="button"
                  >
                    I confirm — outside the US ›
                  </button>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

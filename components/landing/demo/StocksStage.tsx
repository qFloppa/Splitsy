"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, Mail } from "lucide-react";

import { BASE_LABEL } from "@/lib/base-chain";
import { BaseIcon, CoinbaseIcon, DiscordIcon, XIcon } from "../ProviderIcons";

type StockSpec = {
  symbol: string;
  ticker: string;
  name: string;
  navPrice: number;
  multiplier: number;
  shares: string;
  contractShort: string;
  iconUrl: string;
};

const STOCKS: readonly StockSpec[] = [
  {
    symbol: "AAPLc",
    ticker: "AAPL",
    name: "Apple Inc.",
    navPrice: 230.4,
    multiplier: 1.0042,
    shares: "0.50",
    contractShort: "0x4A1c…9E21",
    iconUrl: "https://api.coinbase.com/v1/tokenized-stocks/images/AAPLc.png",
  },
  {
    symbol: "NVDAc",
    ticker: "NVDA",
    name: "NVIDIA Corporation",
    navPrice: 138.2,
    multiplier: 1.0,
    shares: "1.25",
    contractShort: "0x7F80…3B4c",
    iconUrl: "https://api.coinbase.com/v1/tokenized-stocks/images/NVDAc.png",
  },
  {
    symbol: "TSLAc",
    ticker: "TSLA",
    name: "Tesla, Inc.",
    navPrice: 254.0,
    multiplier: 1.0,
    shares: "0.40",
    contractShort: "0x2D5a…6C10",
    iconUrl: "https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png",
  },
  {
    symbol: "AMZNc",
    ticker: "AMZN",
    name: "Amazon.com, Inc.",
    navPrice: 212.6,
    multiplier: 1.0,
    shares: "0.75",
    contractShort: "0x9B3e…1A88",
    iconUrl: "https://api.coinbase.com/v1/tokenized-stocks/images/AMZNc.png",
  },
];

type ModeId = "direct" | "escrow" | "ask";

type ModeSpec = {
  id: ModeId;
  tab: string;
  actionLabel: string;
  recipientLabel: string;
  recipientKind: string;
  provider: "x" | "email" | "discord";
  verb: string;
  routeNote: string;
  checks: (stock: StockSpec) => { label: string; proof: string; ok?: boolean }[];
};

const MODES: readonly ModeSpec[] = [
  {
    id: "direct",
    tab: "Direct transfer",
    actionLabel: "Send on Base",
    recipientLabel: "@SplitsyApp",
    recipientKind: "X handle · wallet resolved",
    provider: "x",
    verb: "ERC-20 transfer()",
    routeNote: "Recipient has a Splitsy wallet — shares land directly in their Base address.",
    checks: (s) => [
      { label: "Catalog allowlist", proof: `${s.symbol} · ${s.contractShort}` },
      { label: "WAD multiplier", proof: `uiMultiplier ${s.multiplier.toFixed(4)}× (1e18)` },
      { label: "Compliance preflight", proof: "simulateContract(transfer) → ok", ok: true },
      { label: "Settlement", proof: `confirmed on ${BASE_LABEL}`, ok: true },
    ],
  },
  {
    id: "escrow",
    tab: "Handle escrow",
    actionLabel: "Escrow on Base",
    recipientLabel: "info@splitsy.xyz",
    recipientKind: "Email · not on Splitsy yet",
    provider: "email",
    verb: "StockHandleEscrow.deposit()",
    routeNote: "No wallet yet — held onchain under keccak256(handle). Claim on sign-in or reclaim anytime.",
    checks: (s) => [
      { label: "Handle commitment", proof: 'keccak256("email:info@splitsy.xyz")' },
      { label: "Exact custody", proof: `received == rawUnits · ${s.symbol}` },
      { label: "Release guard", proof: "EIP-712 attester · rolling 24h cap" },
      { label: "Sender safety", proof: "unconditional reclaim() anytime", ok: true },
    ],
  },
  {
    id: "ask",
    tab: "Stock ask",
    actionLabel: "Request shares",
    recipientLabel: "Splitsy",
    recipientKind: "Discord username · open ask",
    provider: "discord",
    verb: "POST /api/base/stocks/asks",
    routeNote: "Ask a friend for shares by handle or wallet. Their transfer tx settles the ask onchain.",
    checks: (s) => [
      { label: "Ask created", proof: `${s.shares} ${s.symbol} requested` },
      { label: "Counterparty notified", proof: "matched by Discord handle" },
      { label: "Onchain verification", proof: "Transfer event parsed on Base", ok: true },
      { label: "Status", proof: "settled · txHash recorded", ok: true },
    ],
  },
];

function StockLogo({ stock }: { stock: StockSpec }) {
  const [failed, setFailed] = useState(false);

  return (
    <span aria-hidden="true" className="lp-stock-logo">
      {!failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt=""
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          referrerPolicy="no-referrer"
          src={stock.iconUrl}
        />
      ) : (
        <span className="lp-stock-logo-fallback">{stock.ticker.slice(0, 3)}</span>
      )}
    </span>
  );
}

function ProviderMark({ provider }: { provider: ModeSpec["provider"] }) {
  if (provider === "x") return <XIcon size={14} />;
  if (provider === "discord") return <DiscordIcon size={14} />;
  return <Mail size={14} />;
}

function formatUsd(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

/**
 * Interactive editorial stage for Base B20 tokenized stocks.
 *
 * Cycles gently through the three real transfer flows (direct transfer,
 * StockHandleEscrow, and stock asks) when visible, and yields immediately to
 * manual selection of either stock or mode. Under prefers-reduced-motion it
 * renders the crisp resting frame without auto-cycling or spring travel.
 */
export function StocksStage() {
  const reduced = useReducedMotion();
  const stageRef = useRef<HTMLDivElement>(null);
  const [stockIdx, setStockIdx] = useState(0);
  const [modeIdx, setModeIdx] = useState(0);
  const [manual, setManual] = useState(false);
  const [inView, setInView] = useState(false);

  const stock = STOCKS[stockIdx];
  const mode = MODES[modeIdx];
  const checks = mode.checks(stock);

  const sharesNum = Number(stock.shares);
  const usdEstimate = sharesNum * stock.navPrice;
  const rawUnits = Math.floor((sharesNum * 1e8) / stock.multiplier);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Gentle auto-advance across the three modes while visible and untouched.
  useEffect(() => {
    if (reduced || manual || !inView) return;
    const timer = window.setInterval(() => {
      setModeIdx((prev) => (prev + 1) % MODES.length);
    }, 5800);
    return () => window.clearInterval(timer);
  }, [reduced, manual, inView]);

  const selectStock = (idx: number) => {
    setManual(true);
    setStockIdx(idx);
  };

  const selectMode = (idx: number) => {
    setManual(true);
    setModeIdx(idx);
  };

  return (
    <div
      className="relative grid gap-x-[clamp(1.5rem,1rem+2.5vw,4rem)] gap-y-8 p-5 md:grid-cols-[minmax(0,0.92fr)_minmax(0,1.18fr)] md:p-8"
      ref={stageRef}
    >
      <p className="sr-only">
        Interactive Base tokenized stock preview: pick between AAPLc, NVDAc, TSLAc, and AMZNc and inspect
        direct B20 transfer with onchain compliance preflight, StockHandleEscrow for unregistered handles,
        and peer-to-peer stock asks.
      </p>

      {/* LEFT · Verified B20 catalog selector */}
      <div className="flex min-w-0 flex-col">
        <div className="flex items-baseline justify-between gap-4">
          <span className="settle-label inline-flex items-center gap-1.5">
            <CoinbaseIcon size={12} />
            01 · Verified B20 catalog
          </span>
          <span className="bill-poster-fact">ERC-8056 · 8 dec</span>
        </div>

        <div className="lp-rows mt-3" role="listbox" aria-label="Choose a tokenized stock">
          {STOCKS.map((item, idx) => {
            const active = idx === stockIdx;
            return (
              <button
                aria-selected={active}
                className="lp-stock-option lp-row w-full grid-cols-[auto_minmax(0,1fr)_auto] text-left"
                data-active={active ? "true" : "false"}
                key={item.symbol}
                onClick={() => selectStock(idx)}
                role="option"
                type="button"
              >
                <StockLogo stock={item} />
                <span className="min-w-0">
                  <span className="flex items-baseline gap-2">
                    <span className="text-[1rem] font-normal text-[var(--pay-poster-fg)]">
                      {item.symbol}
                    </span>
                    <span className="mono text-[0.72rem] text-[var(--pay-poster-dim)]">
                      {item.ticker}
                    </span>
                  </span>
                  <span className="lp-row-body block truncate">{item.name}</span>
                </span>
                <span className="text-right">
                  <span className="bill-figure-sm block">{formatUsd(item.navPrice)}</span>
                  <span className="mono text-[0.68rem] text-[var(--pay-poster-dim)]">
                    {item.multiplier === 1 ? "1.0000×" : `${item.multiplier.toFixed(4)}×`}
                  </span>
                </span>
                {active && !reduced ? (
                  <motion.span
                    aria-hidden="true"
                    className="lp-stock-active-bar"
                    layoutId="lp-stock-active-bar"
                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        <p className="bill-options-hint mt-4">
          Address-first allowlist sourced from Coinbase&apos;s Tokenized Stocks API. Indicative NAV shown
          for preview; live balances read via Base multicall3.
        </p>
      </div>

      {/* RIGHT · Printed transfer ticket + preflight proof rail */}
      <div className="flex min-w-0 flex-col justify-between">
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <span className="settle-label inline-flex items-center gap-1.5">
              <BaseIcon size={12} />
              02 · {mode.tab}
            </span>
            <span className="mono text-[0.72rem] text-[var(--pay-poster-dim)]">{mode.verb}</span>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              animate={{ opacity: 1, y: 0 }}
              className="mt-4"
              exit={reduced ? undefined : { opacity: 0, y: -6 }}
              initial={reduced ? false : { opacity: 0, y: 8 }}
              key={`${stock.symbol}-${mode.id}`}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* Hero transfer readout */}
              <div className="bill-cell">
                <div className="flex items-center justify-between gap-4">
                  <span className="settle-label">
                    {mode.id === "ask" ? "Requested share amount" : "Transfer amount"}
                  </span>
                  <span className="mono text-[0.72rem] text-[var(--pay-poster-dim)]">
                    ≈ {formatUsd(usdEstimate)}
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="bill-figure">
                    {stock.shares}
                  </span>
                  <span className="lp-stock-ticker-display">{stock.symbol}</span>
                </div>

                <div className="bill-cell-rule" />

                <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="lp-row-proof">
                    rawUnits: {rawUnits.toLocaleString("en-US")} ({stock.contractShort})
                  </span>
                  <span className="settle-label">{BASE_LABEL}</span>
                </div>
              </div>

              {/* Recipient line */}
              <div className="bill-payer mt-4">
                <div className="bill-payer-line">
                  <span className="bill-payer-target flex min-w-0 items-baseline">
                    <span className="bill-payer-mark self-center text-[var(--pay-poster-dim)]">
                      <ProviderMark provider={mode.provider} />
                    </span>
                    <span className="truncate">{mode.recipientLabel}</span>
                  </span>
                  <span className="settle-label shrink-0" data-tone="ok">
                    {mode.id === "escrow" ? "Escrowed" : mode.id === "ask" ? "Open ask" : "Resolved"}
                  </span>
                </div>
                <div className="bill-payer-meta">
                  <span className="settle-label">{mode.recipientKind}</span>
                </div>
              </div>

              {/* Preflight & execution proof rows */}
              <ol className="lp-rows mt-4 list-none p-0">
                {checks.map((row, idx) => (
                  <motion.li
                    animate={{ opacity: 1, y: 0 }}
                    className="lp-row grid-cols-[auto_minmax(0,1fr)_auto]"
                    initial={reduced ? false : { opacity: 0.25, y: 4 }}
                    key={row.label}
                    transition={
                      reduced
                        ? { duration: 0 }
                        : { duration: 0.32, delay: idx * 0.11, ease: [0.16, 1, 0.3, 1] }
                    }
                  >
                    <span
                      aria-hidden="true"
                      className="lp-check-dot self-center"
                      data-done="true"
                      data-tone={row.ok ? "ok" : undefined}
                    >
                      <Check size={10} strokeWidth={2.5} />
                    </span>
                    <span className="settle-label self-center">{row.label}</span>
                    <span
                      className="lp-row-proof self-center text-right"
                      data-tone={row.ok ? "ok" : undefined}
                    >
                      {row.proof}
                    </span>
                  </motion.li>
                ))}
              </ol>

              <p className="lp-row-body mt-4">{mode.routeNote}</p>
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="bill-poster-foot">
          <span className="settle-action pointer-events-none select-none">{mode.actionLabel}</span>
          <span className="settle-label" data-tone="ok">
            {BASE_LABEL} · preflight passed
          </span>
        </div>
      </div>

      {/* Mode rail — same grammar as DemoStage's step rail */}
      <nav aria-label="Base stock transfer modes" className="lp-plate-steps col-span-full mt-2">
        {MODES.map((m, i) => (
          <button
            aria-current={i === modeIdx ? "true" : undefined}
            className="iou-provider bill-toggle"
            key={m.id}
            onClick={() => selectMode(i)}
            type="button"
          >
            <span className="lp-step-num">{String(i + 1).padStart(2, "0")}</span> {m.tab}
          </button>
        ))}
      </nav>
    </div>
  );
}

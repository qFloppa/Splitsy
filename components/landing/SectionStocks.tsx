"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import gsap from "gsap";
import { ArrowRight } from "lucide-react";

import { BASE_LABEL, forBaseNetwork } from "@/lib/base-chain";

import { BrowserFrame } from "./BrowserFrame";
import { StocksStage } from "./demo/StocksStage";
import { MagneticButton } from "./MagneticButton";
import { useReveal } from "./useReveal";

const GUARANTEES = [
  {
    label: "Verified catalog & preflight",
    body: "Every stock is indexed by checksummed contract address from Coinbase's Tokenized Stocks API, and every transfer is simulated onchain before you sign.",
    proof: "simulateContract(transfer) → catch policy blocks early",
  },
  {
    label: "Non-rebasing B20 math",
    body: "Raw ERC-20 units never mutate on splits or dividends. Shares convert cleanly via onchain uiMultiplier (1e18 WAD) in exact BigInt arithmetic.",
    proof: "raw = floor(uiUnits × 1e18 / uiMultiplier)",
  },
  {
    label: "Handle escrow & reclaim",
    body: "Send shares to someone who isn't on Splitsy yet. StockHandleEscrow holds them on Base until they sign in — and lets the sender reclaim unconditionally anytime.",
    proof: "StockHandleEscrow · immutable EIP-712 attester",
    ok: true,
  },
];

export function SectionStocks() {
  const headRef = useReveal<HTMLDivElement>("top 78%");
  const specsRef = useReveal<HTMLDivElement>("top 80%");
  const frameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const frame = frameRef.current;
    if (!frame) return;

    const tween = gsap.fromTo(
      frame,
      { rotateX: 7, scale: 0.965, y: 28, transformPerspective: 1200 },
      {
        rotateX: 0,
        scale: 1,
        y: 0,
        ease: "none",
        scrollTrigger: {
          trigger: frame,
          start: "top 92%",
          end: "top 44%",
          scrub: 0.6,
        },
      },
    );

    return () => {
      tween.scrollTrigger?.kill();
      tween.kill();
    };
  }, []);

  return (
    <section aria-labelledby="stocks-heading" className="bill-poster scroll-mt-24" id="stocks">
      <div className="lp-measure" ref={headRef}>
        <div className="bill-poster-head">
          <span className="settle-label" data-reveal="item">
            <span className="lp-step">02</span> Tokenized stocks on Base
          </span>
          <span className="bill-poster-fact" data-reveal="item">
            Coinbase B20 / ERC-8056 · <b>{BASE_LABEL}</b>
          </span>
        </div>
        <h2 className="lp-display-lg mt-4 max-w-4xl" data-reveal="lead" id="stocks-heading">
          Send a share of Apple
          <br />
          <span className="lp-headline-accent">Like sending a text</span>
        </h2>
        <p className="lp-lede mt-5 max-w-2xl" data-reveal="lead">
          Splitsy&apos;s IOU poster now moves Coinbase B20 tokenized stocks on Base right alongside USDC on
          Arc. Send fractional shares directly, ask a friend for shares, or escrow them to any X, Discord,
          or email handle before they even have a wallet.
        </p>
      </div>

      <div className="lp-measure bill-poster-body">
        <div ref={frameRef} style={{ transformStyle: "preserve-3d" }}>
          <BrowserFrame
            label="splitsy.xyz/app · IOU · Stocks"
            note={`${BASE_LABEL} · ${forBaseNetwork("B20 mainnet", "TestB20Stock · Base Sepolia")}`}
          >
            <StocksStage />
          </BrowserFrame>
        </div>
      </div>

      <div className="lp-measure mt-10" ref={specsRef}>
        <ol className="bill-contents list-none">
          {GUARANTEES.map((item, index) => (
            <li className="bill-cell" data-reveal="item" key={item.label}>
              <span className="settle-label">
                <span className="lp-step-num">{String(index + 1).padStart(2, "0")}</span> {item.label}
              </span>
              <span className="bill-contents-label">{item.body}</span>
              <div className="bill-cell-rule lp-rule" data-rule />
              <p className="lp-row-proof mt-2" data-tone={item.ok ? "ok" : undefined}>
                {item.ok ? "✓ " : ""}
                {item.proof}
              </p>
            </li>
          ))}
        </ol>

        <div className="bill-poster-foot">
          <MagneticButton>
            <Link className="settle-action lp-call" data-reveal="item" href="/app">
              Try stock transfers
              <ArrowRight aria-hidden size="0.6em" />
            </Link>
          </MagneticButton>
          <span className="bill-poster-fact" data-reveal="item">
            non-US eligible jurisdictions · onchain B20 compliance enforced by issuer
          </span>
        </div>
      </div>
    </section>
  );
}

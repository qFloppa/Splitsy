"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { ARC_LABEL, MONEY_NOTE } from "@/lib/arc-chain";
import { BASE_LABEL } from "@/lib/base-chain";

import { MagneticButton } from "./MagneticButton";
import { useReveal } from "./useReveal";

export function FinalCTA() {
  const ref = useReveal<HTMLElement>("top 82%");

  return (
    <section aria-labelledby="cta-heading" className="bill-poster" data-last ref={ref}>
      <div className="lp-measure">
        <h2 className="lp-display max-w-4xl" data-reveal="lead" id="cta-heading">
          Stop chasing <span className="lp-headline-accent">IOUs.</span>
        </h2>
        <p className="lp-lede mt-6 max-w-xl" data-reveal="lead">
          Split a dinner in USDC on Arc, or send fractional shares on Base to any handle — one poster,
          nothing to install.
        </p>
        <div className="bill-poster-foot">
          <MagneticButton>
            <Link className="settle-action lp-call" data-reveal="item" href="/app">
              Start splitting
              <ArrowRight aria-hidden size="0.6em" />
            </Link>
          </MagneticButton>
          <span className="settle-label" data-reveal="item">
            {ARC_LABEL} · {BASE_LABEL} · {MONEY_NOTE} · nothing to install
          </span>
        </div>
      </div>
    </section>
  );
}

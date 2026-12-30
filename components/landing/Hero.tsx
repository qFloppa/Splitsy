"use client";

import { useEffect, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import gsap from "gsap";
import { ArrowRight } from "lucide-react";
import SplitType from "split-type";

import { ARC_LABEL } from "@/lib/arc-chain";
import { BASE_LABEL } from "@/lib/base-chain";

import { MagneticButton } from "./MagneticButton";
import { ArcIcon, BaseIcon } from "./ProviderIcons";

// The four facts a visitor needs before they scroll, set as the app's own
// figures rail: caps label, figure, hairline. A spec sheet, not a feature grid.
const FACTS = [
  { label: "USDC settlement", figure: "Arc", note: "USDC-native L1 · sub-second finality" },
  { label: "Tokenized stocks", figure: "Base", note: "Coinbase B20 · direct, asks & handle escrow" },
  { label: "Ways to tag someone", figure: "4", note: "X · Discord · email · wallet" },
  { label: "Paid agent APIs", figure: "7", note: "x402 · from half a cent a call" },
];

/**
 * The hero.
 *
 * Type: .lp-display is Clash 300 at −0.032em — .bill-display's weight and
 * tracking, the voice the app sets a scanned receipt's merchant in.
 *
 * Motion: SplitType splits into masked lines and words, then each word slides up
 * out of its line's clip with a 2° settle rotation — the page "prints" itself
 * rather than fading in. Runs once, after fonts load, so the split measures the
 * real glyphs and never reflows mid-animation. The rail's hairlines draw
 * themselves left to right at the end of the same timeline, so the spec sheet
 * assembles under the headline instead of arriving with it.
 *
 * Authored in its FINAL state and driven by .from() tweens, so under
 * prefers-reduced-motion the resting frame is the correct one.
 */
export function Hero() {
  const headlineRef = useRef<HTMLHeadingElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const ledeRef = useRef<HTMLParagraphElement>(null);
  const stampRef = useRef<HTMLDivElement>(null);
  const callRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const headline = headlineRef.current;
    if (!headline) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      headline.dataset.ready = "";
      return;
    }

    let split: SplitType | null = null;
    let timeline: gsap.core.Timeline | null = null;
    let cancelled = false;

    document.fonts.ready.then(() => {
      if (cancelled) return;

      split = new SplitType(headline, { types: "lines,words" });
      const words = split.words ?? [];
      // SplitType leaves the S logo as its own sibling in the first line; fold
      // it into the first word ("plit") so logo and letters slide up as one.
      const sLogo = headline.querySelector("[data-hero-s]");
      if (sLogo && words[0]) words[0].prepend(sLogo);
      gsap.set(words, { yPercent: 118, rotate: 2.1 });
      headline.dataset.ready = "";

      const rail = railRef.current;
      const rules = rail?.querySelectorAll("[data-rule]") ?? [];
      const cells = rail?.querySelectorAll("[data-rail-cell]") ?? [];

      timeline = gsap
        .timeline({ defaults: { ease: "expo.out" } })
        .from(stampRef.current, { autoAlpha: 0, y: 8, duration: 0.55 }, 0)
        .to(
          words,
          { yPercent: 0, rotate: 0, duration: 1.05, stagger: { each: 0.072, from: "start" } },
          0.12,
        )
        .from(ledeRef.current, { y: 18, autoAlpha: 0, duration: 0.8 }, "-=0.65")
        .from(callRef.current, { y: 14, autoAlpha: 0, duration: 0.7 }, "-=0.55")
        .from(cells, { y: 16, autoAlpha: 0, duration: 0.6, stagger: 0.075 }, "-=0.45")
        .from(rules, { scaleX: 0, duration: 0.9, stagger: 0.075 }, "<0.1")
        .add(() => {
          headline.dataset.revealed = "";
        });
    });

    return () => {
      cancelled = true;
      timeline?.kill();
      split?.revert();
    };
  }, []);

  return (
    <section aria-labelledby="hero-heading" className="lp-measure relative">
      <div className="flex flex-col items-start justify-center pt-14 pb-[clamp(2rem,1rem+2.5vw,4rem)] sm:pt-20 lg:pt-24">
        <div className="lp-network-strip" ref={stampRef}>
          <span className="settle-label app-network inline-flex items-center gap-1.5">
            <ArcIcon size={12} />
            {ARC_LABEL}
          </span>
          <span aria-hidden="true" className="lp-network-sep">
            /
          </span>
          <span className="settle-label inline-flex items-center gap-1.5">
            <BaseIcon size={12} />
            {BASE_LABEL} · B20 stocks
          </span>
        </div>

        <h1 className="lp-display lp-hero-headline mt-5" id="hero-heading" ref={headlineRef}>
          <span data-hero-s>
            <Image
              alt="S"
              className="lp-hero-s lp-hero-s-light"
              fetchPriority="high"
              height={1310}
              sizes="120px"
              src="/splitsy-dark.png"
              width={1200}
            />
            <Image
              alt="S"
              className="lp-hero-s lp-hero-s-dark"
              fetchPriority="high"
              height={429}
              sizes="120px"
              src="/splitsy2.png"
              width={323}
            />
          </span>
          plit any receipt
          <br />
          <span className="lp-headline-accent">Send USDC or stocks</span>
          <br />
          <span className="lp-headline-accent">To anyone</span>
        </h1>

        <p className="lp-lede mt-8 max-w-2xl" ref={ledeRef}>
          Scan a receipt, tag friends by X, Discord, email, or wallet, and settle in USDC on Arc — or send
          and ask for Coinbase B20 tokenized stocks on Base, escrowed until they sign in. Or fund an agent
          to settle your shares under ceilings you set.
        </p>

        <div className="mt-10 flex flex-wrap items-baseline gap-x-10 gap-y-4" ref={callRef}>
          <MagneticButton>
            <Link className="settle-action lp-call" href="/app">
              Start splitting
              <ArrowRight aria-hidden size="0.6em" />
            </Link>
          </MagneticButton>
          <a className="iou-provider bill-toggle" href="#stocks">
            Explore Base stocks
          </a>
        </div>

        <div className="bill-poster-rail lp-hero-rail mt-[clamp(3rem,2rem+4vw,5.5rem)] w-full" ref={railRef}>
          {FACTS.map((fact) => (
            <div className="bill-cell" data-rail-cell key={fact.label}>
              <span className="settle-label">{fact.label}</span>
              <div className="bill-figure-sm">{fact.figure}</div>
              <div className="bill-cell-rule lp-rule" data-rule />
              <p className="lp-row-body mt-2">{fact.note}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

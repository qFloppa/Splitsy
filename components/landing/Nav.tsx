"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Moon, Sun } from "lucide-react";

import { useTheme } from "@/lib/use-theme";

const SECTION_LINKS = [
  { id: "demo", label: "How it works" },
  { id: "stocks", label: "Stocks" },
  { id: "agent", label: "Agents" },
  { id: "market", label: "Market" },
] as const;

// The landing's header, in the app's own grammar: .app-nav for where you are,
// .app-tools for what doesn't change where you are, and .bill-toggle's rule
// under whichever word is live. Sticky over scrolling content, earning its
// ground and a 1px scroll-progress hairline once the hero begins to move.
export function Nav() {
  const { theme, setTheme } = useTheme();
  const ref = useRef<HTMLElement>(null);
  const progressRef = useRef<HTMLSpanElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    const header = ref.current;
    if (!header) return;

    // Sentinel + IntersectionObserver for stuck state — off the main thread.
    const sentinel = document.createElement("div");
    sentinel.setAttribute("aria-hidden", "true");
    sentinel.style.cssText = "position:absolute;top:0;height:1px;width:1px;pointer-events:none";
    document.body.prepend(sentinel);

    const io = new IntersectionObserver(
      ([entry]) => {
        header.dataset.stuck = entry.isIntersecting ? "false" : "true";
      },
      { threshold: 0 },
    );
    io.observe(sentinel);

    // Track which landing section is currently active so the nav underline
    // glides along as the visitor reads.
    const targets = SECTION_LINKS.map((s) => document.getElementById(s.id)).filter(
      (el): el is HTMLElement => el !== null,
    );
    const visible = new Map<string, number>();
    const sectionIo = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visible.set(entry.target.id, entry.intersectionRatio);
          } else {
            visible.delete(entry.target.id);
          }
        }
        if (visible.size === 0) {
          if (window.scrollY < 260) setActiveId(null);
          return;
        }
        let bestId: string | null = null;
        let bestRatio = -1;
        for (const [id, ratio] of visible) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestId = id;
          }
        }
        setActiveId(bestId);
      },
      { rootMargin: "-22% 0px -52% 0px", threshold: [0, 0.15, 0.35, 0.6] },
    );
    targets.forEach((el) => sectionIo.observe(el));

    // Whisper-quiet 1px reading-progress hairline along the masthead's foot.
    let rafId = 0;
    const updateProgress = () => {
      rafId = 0;
      const bar = progressRef.current;
      if (!bar) return;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const pct = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      bar.style.transform = `scaleX(${pct})`;
    };
    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(updateProgress);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    updateProgress();

    return () => {
      io.disconnect();
      sectionIo.disconnect();
      window.removeEventListener("scroll", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
      sentinel.remove();
    };
  }, []);

  return (
    <header className="lp-masthead" data-stuck="false" ref={ref}>
      <div className="lp-measure flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3">
        <Link aria-label="Splitsy home" className="brand-lockup" href="/">
          <span className="logo-crop logo-crop-app">
            <Image alt="Splitsy" className="logo-crop-image" height={1024} priority src="/splitsy.png" width={1536} />
          </span>
        </Link>

        <nav aria-label="Main" className="app-rails">
          {/* Rooted at "/", not bare "#demo": this header is also the /api page's
              header, where a bare fragment points at a section that isn't on the
              page and the link does nothing. */}
          <div className="bill-views app-nav">
            {SECTION_LINKS.map((item) => (
              <Link
                aria-current={activeId === item.id ? "location" : undefined}
                className="iou-provider bill-toggle"
                href={`/#${item.id}`}
                key={item.id}
              >
                {item.label}
              </Link>
            ))}
          </div>
          <div className="app-tools">
            <Link className="iou-provider bill-toggle" href="/safety">
              Safety
            </Link>
            <Link className="iou-provider bill-toggle" href="/docs">
              Docs
            </Link>
            <Link className="iou-provider bill-toggle" href="/api">
              API
            </Link>
            <Link className="iou-provider bill-toggle" href="/app">
              Launch app
            </Link>
            <button
              aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
              className="iou-provider app-icon"
              onClick={() => setTheme((current) => (current === "light" ? "dark" : "light"))}
              type="button"
            >
              {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
            </button>
          </div>
        </nav>
      </div>
      <span aria-hidden="true" className="lp-scroll-progress" ref={progressRef} />
    </header>
  );
}

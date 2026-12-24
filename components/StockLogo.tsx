"use client";

import { useState } from "react";
import { motion } from "framer-motion";

// Deterministic accent hue from the stock symbol so fallback monograms feel
// intentional and distinct across hundreds of tickers.
function tickerAccent(symbol: string): { bg: string; fg: string; ring: string } {
  let hash = 0;
  for (let i = 0; i < symbol.length; i++) {
    hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  }
  const palettes = [
    { bg: "rgba(0, 82, 255, 0.14)", fg: "#2563eb", ring: "rgba(0, 82, 255, 0.28)" },
    { bg: "rgba(23, 165, 107, 0.14)", fg: "#10b981", ring: "rgba(23, 165, 107, 0.28)" },
    { bg: "rgba(99, 102, 241, 0.14)", fg: "#6366f1", ring: "rgba(99, 102, 241, 0.28)" },
    { bg: "rgba(14, 165, 233, 0.14)", fg: "#0284c7", ring: "rgba(14, 165, 233, 0.28)" },
    { bg: "rgba(234, 88, 12, 0.14)", fg: "#ea580c", ring: "rgba(234, 88, 12, 0.28)" },
    { bg: "rgba(168, 85, 247, 0.14)", fg: "#9333ea", ring: "rgba(168, 85, 247, 0.28)" },
  ];
  return palettes[hash % palettes.length];
}

export function StockLogo({
  symbol,
  underlyingTicker,
  name,
  iconUrl,
  size = 40,
  className = "",
}: {
  symbol: string;
  underlyingTicker?: string;
  name: string;
  iconUrl: string | null;
  size?: number;
  className?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const accent = tickerAccent(symbol);
  const label = (underlyingTicker ?? symbol).slice(0, 4).toUpperCase();

  return (
    <div
      className={`relative shrink-0 overflow-hidden rounded-full select-none ${className}`}
      style={{
        width: size,
        height: size,
        background: accent.bg,
        boxShadow: `inset 0 0 0 1px ${accent.ring}`,
      }}
      title={name}
    >
      {/* Crisp monogram fallback — visible immediately while image fades in */}
      <div
        className="absolute inset-0 flex items-center justify-center font-semibold tracking-tight"
        style={{
          color: accent.fg,
          fontSize: Math.max(10, Math.round(size * 0.28)),
          opacity: loaded && !failed ? 0 : 1,
          transition: "opacity 220ms ease",
        }}
        aria-hidden={loaded && !failed}
      >
        {label}
      </div>

      {iconUrl && !failed ? (
        <motion.img
          alt={`${name} (${symbol}) logo`}
          src={iconUrl}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: loaded ? 1 : 0, scale: loaded ? 1 : 0.92 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : null}
    </div>
  );
}

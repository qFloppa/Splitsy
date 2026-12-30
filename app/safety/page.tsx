import type { Metadata } from "next";
import { createPublicClient, http } from "viem";

import { getEscrowBounds } from "@/lib/arc-read";
import { BASE, BASE_LABEL, baseAddressUrl } from "@/lib/base-chain";
import { describeDailyCeiling, describeHoldWindow } from "@/lib/security-facts";
import { shortenAddress, siteContracts } from "@/lib/site-contracts";
import {
  BASE_STOCK_ESCROW_ADDRESS,
  isStockEscrowConfigured,
  STOCK_HANDLE_ESCROW_ABI,
} from "@/lib/stock-escrow";
import { SecurityPage, type StockEscrowInfo } from "@/components/landing/SecurityPage";

// The server half: everything the page says about THIS deployment is gathered
// here and handed down, so components/landing/SecurityPage.tsx holds prose and
// nothing a reader could check against the chain.
//
// Both figures are read live for the reason lib/site-contracts.ts gives about
// the addresses beside them: a trust page that quietly drifts from the
// deployment is worse than one that prints no number. The escrow's two bounds
// are immutable constructor arguments WITH env-var overrides in
// scripts/deploy-handle-escrow.ts, so quoting that script's defaults would be
// quoting what Splitsy meant to deploy rather than what is there.

// Render at request time so the nonce-based CSP (see proxy.ts) is applied to
// this page's framework scripts — the same reason /docs and /legal force it.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Safety",
  description:
    "How Splitsy's contracts protect your money and tokenized stocks, in plain English: no owner, no pause, no way to empty them, how handle escrow works on Arc and Base, and what could still go wrong.",
  openGraph: {
    title: "Splitsy Safety — nobody can move your money, not even us",
    description:
      "No owner, no admin, no pause button, no withdraw-all. What the contracts guarantee across Arc and Base, how escrow works for someone who hasn't joined yet, and an honest list of what could still go wrong.",
  },
};

async function getStockEscrowInfo(): Promise<StockEscrowInfo | null> {
  if (!isStockEscrowConfigured()) return null;

  const baseInfo = {
    label: `StockHandleEscrow (${BASE_LABEL})`,
    address: BASE_STOCK_ESCROW_ADDRESS,
    short: shortenAddress(BASE_STOCK_ESCROW_ADDRESS),
    url: baseAddressUrl(BASE_STOCK_ESCROW_ADDRESS),
  };

  try {
    const client = createPublicClient({
      chain: BASE.chain,
      transport: http(BASE.rpcUrl),
    });
    const [holdWindowRes, maxReleasesRes] = await client.multicall({
      contracts: [
        { address: BASE_STOCK_ESCROW_ADDRESS, abi: STOCK_HANDLE_ESCROW_ABI, functionName: "holdWindow" },
        { address: BASE_STOCK_ESCROW_ADDRESS, abi: STOCK_HANDLE_ESCROW_ABI, functionName: "maxReleasesPerDay" },
      ],
      allowFailure: true,
    });

    const holdWindowSeconds = holdWindowRes.status === "success" ? holdWindowRes.result : null;
    const maxReleases =
      maxReleasesRes.status === "success" && maxReleasesRes.result > 0n
        ? `${new Intl.NumberFormat("en-US").format(maxReleasesRes.result)} releases / 24h`
        : null;

    return {
      ...baseInfo,
      holdWindow: describeHoldWindow(holdWindowSeconds),
      dailyCeiling: maxReleases,
    };
  } catch {
    return { ...baseInfo, holdWindow: null, dailyCeiling: null };
  }
}

export default async function Page() {
  const [{ holdWindowSeconds, maxReleasePerDayUnits }, stockEscrow] = await Promise.all([
    getEscrowBounds(),
    getStockEscrowInfo(),
  ]);

  return (
    <SecurityPage
      contracts={siteContracts()}
      dailyCeiling={describeDailyCeiling(maxReleasePerDayUnits)}
      holdWindow={describeHoldWindow(holdWindowSeconds)}
      stockEscrow={stockEscrow}
    />
  );
}

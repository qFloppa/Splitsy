import type { Metadata } from "next";
import LandingPage from "@/components/landing/LandingPage";
import { ARC_LABEL, forArcNetwork } from "@/lib/arc-chain";
import { BASE_LABEL } from "@/lib/base-chain";

export const metadata: Metadata = {
  title: `Splitsy · split receipts on ${ARC_LABEL}, send tokenized stocks on ${BASE_LABEL}`,
  description: forArcNetwork(
    "Scan a receipt, tag friends by X, Discord, email, or wallet address, settle in USDC on Arc, or send and ask for Coinbase B20 tokenized stocks on Base. One click, nothing to install.",
    "Scan a receipt, tag friends by X, Discord, email, or wallet address, settle in test USDC on Arc Testnet, or transfer B20 tokenized stocks on Base Sepolia. Testnet demo — no real funds.",
  ),
  alternates: { canonical: "/" },
};

export default function Home() {
  return <LandingPage />;
}

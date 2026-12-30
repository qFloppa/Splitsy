"use client";

import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";

import { PRICES } from "@/lib/x402/pricing";
import { ARC, ARC_LABEL, forArcNetwork } from "@/lib/arc-chain";
import { BASE, BASE_LABEL } from "@/lib/base-chain";

import {
  ArcIcon,
  BaseIcon,
  CircleIcon,
  CoinbaseIcon,
  ErcIcon,
  PrivyIcon,
} from "./ProviderIcons";
import { useReveal } from "./useReveal";

type Origin = "Arc" | "Base" | "Coinbase" | "Circle" | "Privy" | "ERC standard";

type Tech = {
  key: string;
  origin: Origin;
  name: string;
  description: string;
  proof: string;
  href: string;
  linkLabel: string;
};

const ORIGIN_ICON: Record<Origin, ReactNode> = {
  Arc: <ArcIcon size={13} />,
  Base: <BaseIcon size={13} />,
  Coinbase: <CoinbaseIcon size={13} />,
  Circle: <CircleIcon size={13} />,
  Privy: <PrivyIcon size={13} />,
  "ERC standard": <ErcIcon size={13} />,
};

/** `0x0077…19B9`, for the proof column. */
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

// Every claim below is checked against the code and official docs — this
// section is the "receipts" for the infrastructure, so keep it accurate.
const STACK: Tech[] = [
  {
    key: "arc",
    origin: "Arc",
    name: "Arc — USDC settlement chain",
    description:
      `The EVM Layer 1 purpose-built for stablecoin finance. Splitsy's bill registry, handle escrow, and recurring tabs are Solidity contracts on ${ARC_LABEL}, and every payment settles with deterministic sub-second finality — one confirmation, no reorgs.`,
    proof: `chainId ${ARC.chainId} · finality < 1s · Malachite BFT`,
    href: "https://docs.arc.io/arc-chain",
    linkLabel: "docs.arc.io",
  },
  {
    key: "base",
    origin: "Base",
    name: "Base — tokenized stock settlement",
    description:
      `Peer-to-peer tokenized stock transfers, asks, and StockHandleEscrow run on ${BASE_LABEL}. Balances are batch-read via multicall3, and every transfer is simulated onchain before you sign.`,
    proof: `chainId ${BASE.chainId} · StockHandleEscrow · multicall3`,
    href: "https://docs.base.org",
    linkLabel: "docs.base.org",
  },
  {
    key: "coinbase-b20",
    origin: "Coinbase",
    name: "B20 / ERC-8056 tokenized stocks",
    description:
      "Verified equities and ETFs indexed strictly by checksummed contract address from Coinbase's Tokenized Stocks API. Non-rebasing raw ERC-20 units convert via onchain uiMultiplier (1e18 WAD) in exact BigInt math, with issuer compliance enforced onchain.",
    proof: "ERC-8056 · balanceOfUI + uiMultiplier · simulateContract",
    href: "https://docs.base.org/specifications/b20/tokenized-stocks",
    linkLabel: "docs.base.org",
  },
  {
    key: "usdc-gas",
    origin: "Arc",
    name: "USDC-native gas",
    description:
      "USDC is Arc's native gas token, so a share and the fee to pay it live in one dollar-denominated asset. No volatile gas token to acquire, hold, or explain.",
    proof: "USDC 0x3600…0000 · fees in USDC",
    href: "https://docs.arc.io/arc/concepts/stablecoin-native-model",
    linkLabel: "docs.arc.io",
  },
  {
    key: "x402",
    origin: "Circle",
    name: "x402 machine payments",
    description:
      "Splitsy's own /api/ocr, /api/fx, /api/agents/review, and four open endpoints answer HTTP 402 with the terms of the call. A buying agent signs an offchain EIP-3009 authorization instead of sending a transaction, paying in USDC with zero gas.",
    proof: `402 → payment-signature → 200 · ${PRICES["/api/ocr"]} per scan`,
    href: "https://developers.circle.com/gateway/nanopayments/concepts/x402",
    linkLabel: "developers.circle.com",
  },
  {
    key: "nanopayments",
    origin: "Circle",
    name: "Gateway batched settlement",
    description:
      "The facilitator verifies each authorization and settles net positions in bulk, paying gas once per batch instead of once per payment. That is what makes a half-cent API call worth charging for at all.",
    proof: `GatewayWalletBatched v1 · ${short(ARC.gatewayWallet)}`,
    href: "https://developers.circle.com/gateway/nanopayments/concepts/batched-settlement",
    linkLabel: "developers.circle.com",
  },
  {
    key: "erc8183",
    origin: "ERC standard",
    name: "ERC-8183 agent jobs",
    description:
      "A settlement is not a hidden server call. Your agent opens a job on Arc's AgenticCommerce deployment and escrows the fee, a second agent does the work, and a third is paid to read the registry and release the escrow only if the debt really settled.",
    proof: "AgenticCommerce 0x0747…4583 · client / provider / evaluator",
    href: "https://docs.arc.io/arc/tutorials/create-your-first-erc-8183-job",
    linkLabel: "docs.arc.io",
  },
  {
    key: "privy-wallets",
    origin: "Privy",
    name: "Embedded wallets",
    description:
      "Sign in with X, Discord, Google, or email and Splitsy mints you an EOA that works across Arc and Base — no seed phrase, no extension, nothing to install. Every payment is confirmed in Privy's own prompt, and you can export the key whenever you want.",
    proof: "EOA · amount decoded from calldata · exportable key",
    href: "https://docs.privy.io/wallets/overview",
    linkLabel: "docs.privy.io",
  },
  {
    key: "privy-policy",
    origin: "Privy",
    name: "Enclave spend ceilings",
    description:
      "An agent's wallet is the same kind of wallet, with a policy attached inside Privy's TEE. The ceiling is enforced where the key is signed, not by Splitsy's servers — so a bug on our side cannot talk the agent into spending more than you allowed.",
    proof: "TEE policy · per-tx cap · per-network rules",
    href: "https://docs.privy.io/controls/policies/overview",
    linkLabel: "docs.privy.io",
  },
  {
    key: "cctp",
    origin: "Circle",
    name: "CCTP v2 bridging",
    description:
      `When someone's USDC sits on another chain, Splitsy pulls it in with Circle's native burn-and-mint protocol via App Kit — from six ${forArcNetwork("", "testnet ")}chains, no wrapped assets, no third-party bridge.`,
    proof: "approve → burn → attest → mint",
    href: "https://developers.circle.com/cctp",
    linkLabel: "developers.circle.com",
  },
  {
    key: "paymaster",
    origin: "Circle",
    name: "Paymaster gas in USDC",
    description:
      "Bridging in normally needs that chain's own gas token. Circle's Paymaster lets the browser wallet pay the fee in USDC instead, funded by an EIP-2612 permit and run as an EIP-7702 authorization on the user's own address.",
    proof: "Paymaster v0.8 0x3BA9…8966 · EIP-7702 + EIP-2612",
    href: "https://developers.circle.com/paymaster",
    linkLabel: "developers.circle.com",
  },
  {
    key: "erc8004",
    origin: "ERC standard",
    name: "ERC-8004 payment reputation",
    description:
      "Paying your share earns portable, verifiable reputation on the ERC-8004 registries Arc pre-deploys. Payers own their identity NFT, and each due-date-graded score commits a hash anyone can recompute against the exact payment it grades.",
    proof: 'IdentityRegistry 0x8004A818… · keccak256("splitsy:bill:<id>:<payTx>")',
    href: "https://docs.arc.io/arc/tutorials/register-your-first-ai-agent",
    linkLabel: "docs.arc.io",
  },
  {
    key: "scp",
    origin: "Circle",
    name: "Smart Contract Platform",
    description:
      "A Circle event monitor watches the registry's DebtPaid event, so payments sent straight from browser wallets — which never touch Splitsy's servers — still fire webhooks and earn reputation.",
    proof: "contracts.eventLog → /api/webhooks/circle",
    href: "https://developers.circle.com/contracts/scp-event-monitoring",
    linkLabel: "developers.circle.com",
  },
];

export function SectionStack() {
  const ref = useReveal<HTMLElement>("top 78%");

  return (
    <section aria-labelledby="stack-heading" className="bill-poster scroll-mt-24" id="stack" ref={ref}>
      <div className="lp-measure">
        <div className="bill-poster-head">
          <span className="settle-label" data-reveal="item">
            <span className="lp-step">10</span> The stack
          </span>
          <span className="bill-poster-fact" data-reveal="item">
            <b>{STACK.length}</b> rails · every row links to its docs
          </span>
        </div>
        <h2 className="lp-display-lg mt-4 max-w-4xl" data-reveal="lead" id="stack-heading">
          No mock rails. <span className="lp-headline-accent">Settled on Arc &amp; Base.</span>
        </h2>
        <p className="lp-lede mt-5 max-w-2xl" data-reveal="lead">
          Nothing under the demo is a stub — Privy&apos;s wallets, Circle&apos;s transfer infrastructure,
          and Coinbase&apos;s B20 tokenized stocks composed across Arc, Base, and open Ethereum standards.
        </p>

        <ul className="lp-rows bill-poster-body list-none p-0">
          {STACK.map((tech) => (
            <li data-reveal="item" key={tech.key}>
              <a
                className="lp-row grid-cols-1 lg:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,18rem)]"
                href={tech.href}
                rel="noopener noreferrer"
                target="_blank"
              >
                <span className="settle-label inline-flex items-center gap-2">
                  <span className="lp-origin-mark">{ORIGIN_ICON[tech.origin]}</span>
                  {tech.origin}
                </span>
                <span className="min-w-0">
                  <span className="block text-[1.05rem] text-[var(--pay-poster-fg)]">{tech.name}</span>
                  <span className="lp-row-body mt-1 block">{tech.description}</span>
                </span>
                <span className="min-w-0">
                  <span className="lp-row-proof block">{tech.proof}</span>
                  <span className="settle-label mt-2 inline-flex items-baseline gap-1">
                    {tech.linkLabel}
                    <ArrowUpRight className="lp-row-out self-center" size={12} />
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

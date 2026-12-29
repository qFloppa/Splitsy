// The single source of truth for which Base network this deployment talks to.
//
// Follows the exact safety discipline of lib/arc-chain.ts:
//   - the switch defaults toward testnet (Base Sepolia, chain 84532) unless
//     explicitly opted into mainnet;
//   - nothing derived from the switch has an independent fallback;
//   - server-only RPC overrides (BASE_RPC_URL / BASE_RPC_URL_MAINNET) win on the
//     server so keyed endpoints never leak into the browser bundle.
//
// Pairing rule:
//   NEXT_PUBLIC_BASE_NETWORK === "mainnet"  -> Base Mainnet (8453)
//   NEXT_PUBLIC_BASE_NETWORK === "testnet"  -> Base Sepolia (84532)
//   unset                                   -> follows NEXT_PUBLIC_ARC_NETWORK
//                                              ("mainnet" -> 8453, else -> 84532)
import type { Chain } from "viem";
import { base, baseSepolia } from "viem/chains";

export type BaseNetwork = "mainnet" | "testnet";

export type BaseProfile = {
  network: BaseNetwork;
  chain: Chain;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  blockscoutUrl: string;
  usdcAddress: `0x${string}`;
  /** eip155:<chainId>, the form Privy and x402 expect. */
  caip2: string;
};

export const BASE_PROFILES: Record<BaseNetwork, BaseProfile> = {
  mainnet: {
    network: "mainnet",
    chain: base,
    chainId: 8453,
    rpcUrl: "https://mainnet.base.org",
    explorerUrl: "https://basescan.org",
    blockscoutUrl: "https://base.blockscout.com",
    usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    caip2: "eip155:8453",
  },
  testnet: {
    network: "testnet",
    chain: baseSepolia,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    explorerUrl: "https://sepolia.basescan.org",
    blockscoutUrl: "https://base-sepolia.blockscout.com",
    usdcAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    caip2: "eip155:84532",
  },
};

export function resolveBaseNetwork(
  baseEnv: string | undefined,
  arcEnv: string | undefined,
): BaseNetwork {
  if (baseEnv === "mainnet") return "mainnet";
  if (baseEnv === "testnet") return "testnet";
  return arcEnv === "mainnet" ? "mainnet" : "testnet";
}

export function resolveBaseProfile(
  network: BaseNetwork,
  rpcOverride?: string,
): BaseProfile {
  const baseProfile = BASE_PROFILES[network];
  const rpcUrl = rpcOverride || baseProfile.rpcUrl;
  return {
    ...baseProfile,
    rpcUrl,
    chain:
      baseProfile.chain.rpcUrls.default.http[0] === rpcUrl
        ? baseProfile.chain
        : { ...baseProfile.chain, rpcUrls: { default: { http: [rpcUrl] } } },
  };
}

const selectedNetwork = resolveBaseNetwork(
  process.env.NEXT_PUBLIC_BASE_NETWORK,
  process.env.NEXT_PUBLIC_ARC_NETWORK,
);

export function forBaseNetwork<T>(mainnet: T, testnet: T): T {
  return selectedNetwork === "mainnet" ? mainnet : testnet;
}

export const BASE = resolveBaseProfile(
  selectedNetwork,
  forBaseNetwork(
    process.env.BASE_RPC_URL_MAINNET || process.env.NEXT_PUBLIC_BASE_RPC_URL_MAINNET,
    process.env.BASE_RPC_URL || process.env.NEXT_PUBLIC_BASE_RPC_URL,
  ),
);

export const BASE_LABEL = forBaseNetwork("Base", "Base Sepolia");

export function baseTxUrl(hash: string): string {
  return `${BASE.explorerUrl}/tx/${hash}`;
}

export function baseAddressUrl(address: string): string {
  return `${BASE.explorerUrl}/address/${address}`;
}

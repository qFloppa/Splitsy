// Shared bridge source-chain list for both Server Components (e.g. /docs) and
// client modules (lib/appkit-bridge.ts, HomeClient, SettleDeck).
//
// Kept separate from lib/appkit-bridge.ts because that file carries "use client"
// (it instantiates Circle's browser AppKit), and importing a value from a
// "use client" module into a Server Component hands the server a client
// reference proxy whose `.map()` / `.length` throw at render time.
import { forArcNetwork } from "./arc-chain.ts";

// These ids are app-kit's own `Blockchain` enum values, not ours: they are
// handed to resolveChainIdentifier() and to kit.bridge() verbatim. Both
// networks' ids are in the union, but only one network's are ever offered —
// bridgeSourceChains below picks the set, so a mainnet build can never present
// a Sepolia the user cannot bridge from.
export type BridgeSourceChain =
  | "Arbitrum_Sepolia"
  | "Avalanche_Fuji"
  | "Base_Sepolia"
  | "Ethereum_Sepolia"
  | "Optimism_Sepolia"
  | "Polygon_Amoy_Testnet"
  | "Arbitrum"
  | "Avalanche"
  | "Base"
  | "Ethereum"
  | "Optimism"
  | "Polygon";

export const bridgeSourceChains: Array<{ id: BridgeSourceChain; label: string }> = forArcNetwork(
  [
    { id: "Base", label: "Base" },
    { id: "Ethereum", label: "Ethereum" },
    { id: "Arbitrum", label: "Arbitrum" },
    { id: "Optimism", label: "Optimism" },
    { id: "Avalanche", label: "Avalanche" },
    { id: "Polygon", label: "Polygon" },
  ],
  [
    { id: "Base_Sepolia", label: "Base Sepolia" },
    { id: "Ethereum_Sepolia", label: "Ethereum Sepolia" },
    { id: "Arbitrum_Sepolia", label: "Arbitrum Sepolia" },
    { id: "Optimism_Sepolia", label: "Optimism Sepolia" },
    { id: "Avalanche_Fuji", label: "Avalanche Fuji" },
    { id: "Polygon_Amoy_Testnet", label: "Polygon Amoy" },
  ],
);

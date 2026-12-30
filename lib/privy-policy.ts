// Pure builder for the Privy enclave policy attached to user agent wallets.
//
// Extracted from scripts/privy-policy.ts so the exact rule set is unit-tested
// without hitting Privy's API, and so capFromPolicy() compatibility is verified
// in CI whenever a rule changes.
//
// Security model (Privy policies are DENY-BY-DEFAULT, and DENY beats ALLOW):
//   1. No catch-all ALLOW on chain_id. Every ALLOW pins both chain_id AND `to`
//      (and where possible the decoded calldata function/spender/amount) so a
//      compromised server or authorization key cannot call arbitrary contracts,
//      cannot approve an attacker as a USDC spender, and cannot execute bare
//      USDC transfers.
//   2. Native `value > 0` is explicitly DENIED. On Arc, the native gas token IS
//      USDC (18 decimals), so an uncapped native value transfer would bypass
//      every ERC-20 calldata rule.
//   3. `transfer.amount > cap` and `payDebtFor.amount > cap` are explicitly
//      DENIED as defense-in-depth (and so lib/privy-wallet.ts:capFromPolicy can
//      read the ceiling back out of the policy).
import { erc20Abi, numberToHex, parseUnits } from "viem";
import type { ArcNetwork } from "./arc-chain.ts";
import { REGISTRY_CALL_ABI } from "./registry-calldata.ts";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type AgentPolicyInput = {
  network: ArcNetwork;
  chainId: number;
  capUsdc: string;
  usdcAddress: `0x${string}`;
  registryAddress: `0x${string}`;
  agenticCommerceAddress?: `0x${string}` | null;
  identityRegistryAddress?: `0x${string}` | null;
};

type PolicyCondition =
  | {
      field_source: "ethereum_transaction";
      field: "chain_id" | "to" | "value";
      operator: "eq" | "gt" | "gte" | "lt" | "lte";
      value: string;
    }
  | {
      field_source: "ethereum_calldata";
      field: string;
      operator: "eq" | "gt" | "gte" | "lt" | "lte";
      value: string;
      abi: readonly unknown[];
    };

export type AgentPolicyRule = {
  name: string;
  method: "eth_signTransaction";
  action: "ALLOW" | "DENY";
  conditions: PolicyCondition[];
};

export type AgentPolicySpec = {
  chain_type: "ethereum";
  version: "1.0";
  name: string;
  rules: AgentPolicyRule[];
  capHex: `0x${string}`;
};

function isConfiguredAddress(address: string | null | undefined): address is `0x${string}` {
  return Boolean(address && /^0x[a-fA-F0-9]{40}$/.test(address) && address.toLowerCase() !== ZERO_ADDRESS);
}

export function buildAgentPolicy(input: AgentPolicyInput): AgentPolicySpec {
  if (!/^\d+(\.\d+)?$/.test(input.capUsdc)) {
    throw new Error(`The cap must be a plain decimal number of USDC, got "${input.capUsdc}"`);
  }
  if (!isConfiguredAddress(input.usdcAddress)) {
    throw new Error("usdcAddress must be a configured non-zero 0x address");
  }
  if (!isConfiguredAddress(input.registryAddress)) {
    throw new Error(
      `BillSplitRegistry address is not configured for ${input.network}. Set NEXT_PUBLIC_BILL_SPLIT_REGISTRY_ADDRESS${input.network === "mainnet" ? "_MAINNET" : ""} first.`,
    );
  }

  // Hex, because a policy `value` is always a string and Privy's amount
  // examples are hex. 6 decimals: these are USDC base units, as on chain.
  const capHex = numberToHex(parseUnits(input.capUsdc, 6));
  const chainIdStr = String(input.chainId);
  const rules: AgentPolicyRule[] = [
    // ── Hard DENY rules (evaluated against every ALLOW) ───────────────────────
    {
      name: "Refuse native USDC value transfers",
      method: "eth_signTransaction",
      action: "DENY",
      conditions: [
        // Arc's native gas currency is USDC (18 decimals). Blocking any
        // non-zero `value` closes the native-transfer bypass completely.
        { field_source: "ethereum_transaction", field: "value", operator: "gt", value: "0x0" },
      ],
    },
    {
      name: `Refuse a USDC transfer over ${input.capUsdc} USDC`,
      method: "eth_signTransaction",
      action: "DENY",
      conditions: [
        // Pinned to the USDC contract because the cap is denominated in USDC's
        // 6 decimals. Bare transfers are also not ALLOW'd below; this DENY is
        // defense-in-depth and lets capFromPolicy() read the ceiling.
        { field_source: "ethereum_transaction", field: "to", operator: "eq", value: input.usdcAddress },
        { field_source: "ethereum_calldata", field: "transfer.amount", operator: "gt", value: capHex, abi: erc20Abi },
      ],
    },
    {
      name: `Refuse a payDebtFor over ${input.capUsdc} USDC`,
      method: "eth_signTransaction",
      action: "DENY",
      // No `to` condition here: even if a registry address changes, any
      // payDebtFor above the cap is denied.
      conditions: [
        {
          field_source: "ethereum_calldata",
          field: "payDebtFor.amount",
          operator: "gt",
          value: capHex,
          abi: REGISTRY_CALL_ABI,
        },
      ],
    },

    // ── Scoped ALLOW rules (deny-by-default: nothing else can be signed) ──────
    {
      name: `Allow payDebtFor on BillSplitRegistry up to ${input.capUsdc} USDC`,
      method: "eth_signTransaction",
      action: "ALLOW",
      conditions: [
        { field_source: "ethereum_transaction", field: "chain_id", operator: "eq", value: chainIdStr },
        { field_source: "ethereum_transaction", field: "to", operator: "eq", value: input.registryAddress },
        {
          field_source: "ethereum_calldata",
          field: "payDebtFor.amount",
          operator: "lte",
          value: capHex,
          abi: REGISTRY_CALL_ABI,
        },
      ],
    },
    {
      name: "Allow USDC approve for BillSplitRegistry only",
      method: "eth_signTransaction",
      action: "ALLOW",
      conditions: [
        { field_source: "ethereum_transaction", field: "chain_id", operator: "eq", value: chainIdStr },
        { field_source: "ethereum_transaction", field: "to", operator: "eq", value: input.usdcAddress },
        {
          field_source: "ethereum_calldata",
          field: "approve.spender",
          operator: "eq",
          value: input.registryAddress,
          abi: erc20Abi,
        },
      ],
    },
  ];

  // ERC-8183 job market (createJob + fund, plus USDC approve for the job fee).
  // Only included when configured — absent on Arc mainnet until predeployed.
  if (isConfiguredAddress(input.agenticCommerceAddress)) {
    rules.push(
      {
        name: "Allow USDC approve for AgenticCommerce only",
        method: "eth_signTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "ethereum_transaction", field: "chain_id", operator: "eq", value: chainIdStr },
          { field_source: "ethereum_transaction", field: "to", operator: "eq", value: input.usdcAddress },
          {
            field_source: "ethereum_calldata",
            field: "approve.spender",
            operator: "eq",
            value: input.agenticCommerceAddress,
            abi: erc20Abi,
          },
        ],
      },
      {
        name: "Allow AgenticCommerce job calls",
        method: "eth_signTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "ethereum_transaction", field: "chain_id", operator: "eq", value: chainIdStr },
          { field_source: "ethereum_transaction", field: "to", operator: "eq", value: input.agenticCommerceAddress },
        ],
      },
    );
  }

  // ERC-8004 agent identity registration (one-time NFT mint).
  if (isConfiguredAddress(input.identityRegistryAddress)) {
    rules.push({
      name: "Allow ERC-8004 identity registration",
      method: "eth_signTransaction",
      action: "ALLOW",
      conditions: [
        { field_source: "ethereum_transaction", field: "chain_id", operator: "eq", value: chainIdStr },
        { field_source: "ethereum_transaction", field: "to", operator: "eq", value: input.identityRegistryAddress },
      ],
    });
  }

  // Privy refuses a policy name of 50 characters or more.
  const name = `Splitsy agent (${input.network}) — ${input.capUsdc} USDC per tx`;

  return {
    chain_type: "ethereum",
    version: "1.0",
    name,
    rules,
    capHex,
  };
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAgentPolicy } from "./privy-policy.ts";
import { capFromPolicy } from "./privy-wallet.ts";

const USDC = "0x3600000000000000000000000000000000000000" as const;
const REGISTRY = "0x1111111111111111111111111111111111111111" as const;
const JOBS = "0x2222222222222222222222222222222222222222" as const;
const IDENTITY = "0x3333333333333333333333333333333333333333" as const;

test("agent policy denies native value transfers and caps ERC-20/registry spends", () => {
  const spec = buildAgentPolicy({
    network: "mainnet",
    chainId: 5042,
    capUsdc: "25",
    usdcAddress: USDC,
    registryAddress: REGISTRY,
  });

  // Policy name must stay under Privy's 50-char limit.
  assert.ok(spec.name.length < 50, `policy name too long: ${spec.name.length}`);

  // Native value > 0 is explicitly denied (Arc's native token is USDC).
  const nativeDeny = spec.rules.find(
    (r) =>
      r.action === "DENY" &&
      r.conditions.some((c) => c.field_source === "ethereum_transaction" && c.field === "value" && c.operator === "gt"),
  );
  assert.ok(nativeDeny, "must deny non-zero native value transfers");

  // No catch-all ALLOW rule (every ALLOW must pin `to`).
  const allowRules = spec.rules.filter((r) => r.action === "ALLOW");
  assert.ok(allowRules.length >= 2);
  for (const rule of allowRules) {
    assert.ok(
      rule.conditions.some((c) => c.field_source === "ethereum_transaction" && c.field === "to" && c.operator === "eq"),
      `ALLOW rule "${rule.name}" must pin a destination contract`,
    );
    assert.ok(
      rule.conditions.some(
        (c) => c.field_source === "ethereum_transaction" && c.field === "chain_id" && c.value === "5042",
      ),
      `ALLOW rule "${rule.name}" must pin chain_id`,
    );
  }

  // approve() is only allowed when spender == REGISTRY (not arbitrary spenders).
  const approveRules = allowRules.filter((r) =>
    r.conditions.some((c) => c.field_source === "ethereum_calldata" && c.field === "approve.spender"),
  );
  assert.equal(approveRules.length, 1);
  assert.ok(
    approveRules[0].conditions.some((c) => c.field === "approve.spender" && c.operator === "eq" && c.value === REGISTRY),
  );

  // capFromPolicy still reads 25 USDC (and does NOT misread native value "0x0").
  assert.equal(capFromPolicy(spec), 25);
});

test("agent policy adds scoped ALLOW rules for AgenticCommerce and ERC-8004 when configured", () => {
  const spec = buildAgentPolicy({
    network: "testnet",
    chainId: 5042002,
    capUsdc: "10",
    usdcAddress: USDC,
    registryAddress: REGISTRY,
    agenticCommerceAddress: JOBS,
    identityRegistryAddress: IDENTITY,
  });

  const allowRules = spec.rules.filter((r) => r.action === "ALLOW");
  assert.ok(
    allowRules.some((r) => r.conditions.some((c) => c.field === "approve.spender" && c.value === JOBS)),
    "must allow USDC approve for AgenticCommerce",
  );
  assert.ok(
    allowRules.some((r) => r.conditions.some((c) => c.field === "to" && c.value === JOBS)),
    "must allow calls to AgenticCommerce",
  );
  assert.ok(
    allowRules.some((r) => r.conditions.some((c) => c.field === "to" && c.value === IDENTITY)),
    "must allow calls to ERC-8004 IdentityRegistry",
  );
  assert.equal(capFromPolicy(spec), 10);
});

test("agent policy refuses unconfigured registry or invalid cap", () => {
  assert.throws(
    () =>
      buildAgentPolicy({
        network: "mainnet",
        chainId: 5042,
        capUsdc: "25",
        usdcAddress: USDC,
        registryAddress: "0x0000000000000000000000000000000000000000",
      }),
    /BillSplitRegistry address is not configured/,
  );
  assert.throws(
    () =>
      buildAgentPolicy({
        network: "mainnet",
        chainId: 5042,
        capUsdc: "-5",
        usdcAddress: USDC,
        registryAddress: REGISTRY,
      }),
    /plain decimal number/,
  );
});

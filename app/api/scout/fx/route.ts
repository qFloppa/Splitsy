import { buildScoutDeps, scoutBaseUrl } from "@/lib/scout/deps";
import { FX_PRICE } from "@/lib/scout/scan";
import { canSpend } from "@/lib/x402/spend";
import { quoteUsd } from "@/lib/fx-core";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Browser-facing currency quote. /api/fx itself is x402-paywalled, so Scout buys
// the quote here on the user's behalf — the same nanopayment an external agent
// would make. Falls back to the unpaid lookup whenever paying isn't possible, so
// hand-editing a currency in the UI can never dead-end on a payment problem.
export async function POST(request: Request) {
  if (!(await checkResolveIpLimit(callerIp(request)))) {
    return Response.json({ error: "Too many currency lookups. Wait a minute." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    amount?: number;
    fromCurrency?: string;
  } | null;
  const numericAmount = Number(body?.amount);
  const fromCurrency = typeof body?.fromCurrency === "string" ? body.fromCurrency.trim().toUpperCase() : "USD";

  if (!Number.isFinite(numericAmount) || numericAmount < 0) {
    return Response.json({ error: "Amount must be a non-negative number." }, { status: 400 });
  }
  if (!/^[A-Z]{3}$/.test(fromCurrency)) {
    return Response.json({ error: "fromCurrency must be a 3-letter ISO currency code." }, { status: 400 });
  }

  try {
    const deps = buildScoutDeps(scoutBaseUrl(request));
    if (canSpend(await deps.spentTodayUsd(), FX_PRICE, deps.dailyCapUsd)) {
      const paid = await deps.pay("/api/fx", { amount: numericAmount, fromCurrency });
      await deps.record("spent", "/api/fx", paid.amountUsd, paid.tx);
      return Response.json({ ...paid.result, paid: { amountUsd: paid.amountUsd, tx: paid.tx } });
    }
  } catch {
    // Fall through to the unpaid lookup below.
  }

  try {
    return Response.json({ ...(await quoteUsd(numericAmount, fromCurrency)), degraded: true });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "FX conversion failed." },
      { status: 502 },
    );
  }
}

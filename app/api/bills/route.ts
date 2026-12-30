import { getSessionUser } from "@/lib/session";
import { createBill, listDebtsIOwe, listBillsICreated, type NewDebt } from "@/lib/bills-repo";
import type { IdentityProvider } from "@/lib/types";

const PROVIDERS: readonly IdentityProvider[] = ["x", "discord", "email"];

// Basic email shape check for provider="email" debts (Google + OTP identities
// are both keyed by email). Not RFC-perfect — just enough to reject obvious junk
// before it becomes an unresolvable debt.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }
  const [iOwe, owedToMe] = await Promise.all([listDebtsIOwe(user.id), listBillsICreated(user.id)]);
  return Response.json({ iOwe, owedToMe });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    merchant?: unknown;
    currency?: unknown;
    debts?: unknown;
  } | null;
  if (!body) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const debtsInput = Array.isArray(body.debts) ? body.debts : [];
  if (debtsInput.length > 50) {
    return Response.json({ error: "A bill can include at most 50 people." }, { status: 400 });
  }
  const debts: NewDebt[] = [];
  const ownHandle = user.handle.toLowerCase();
  for (const raw of debtsInput) {
    const handle = String((raw as { handle?: unknown }).handle ?? "").trim().replace(/^@/, "");
    const amount = Number((raw as { amount?: unknown }).amount);
    // Provider defaults to the creator's own so single-platform bills need no
    // per-tag choice; an explicit value must be one we recognise.
    const rawProvider = (raw as { provider?: unknown }).provider;
    const provider = (rawProvider == null ? user.provider : rawProvider) as IdentityProvider;
    if (!PROVIDERS.includes(provider)) {
      return Response.json({ error: "Unknown provider for a tagged person." }, { status: 400 });
    }
    if (!handle || !Number.isFinite(amount) || amount <= 0 || amount >= 1e15) {
      return Response.json({ error: "Each debt needs a handle and a valid positive amount." }, { status: 400 });
    }
    // Email-tagged debts must look like an email — the handle IS the address the
    // Google/OTP user will later sign in with, so a malformed one never resolves.
    if (provider === "email" && !EMAIL_RE.test(handle)) {
      return Response.json({ error: `"${handle}" is not a valid email address.` }, { status: 400 });
    }
    // You can only "tag yourself" when it's the same identity on the same
    // provider — an X @alice and a Discord alice are different people.
    if (provider === user.provider && handle.toLowerCase() === ownHandle) {
      return Response.json({ error: "You can't split a bill with yourself." }, { status: 400 });
    }
    debts.push({ provider, handle, amountUsdc: amount.toFixed(6) });
  }
  if (debts.length === 0) {
    return Response.json({ error: "Add at least one person to split with." }, { status: 400 });
  }

  const total = debts.reduce((sum, d) => sum + Number(d.amountUsdc), 0);
  const merchant = body.merchant ? String(body.merchant).slice(0, 200) : null;
  const currency = body.currency ? String(body.currency).slice(0, 8) : "USD";

  const bill = await createBill({
    creatorUserId: user.id,
    merchant,
    currency,
    totalUsdc: total.toFixed(6),
    debts,
  });
  return Response.json({ bill });
}

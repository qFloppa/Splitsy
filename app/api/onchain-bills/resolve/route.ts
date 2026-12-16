import { lookupParticipantAddress, resolveParticipants } from "@/lib/wallet-resolve";
import { normalizePendingHandle } from "@/lib/pending-wallets-repo";
// Per-provider handle validity, shared with the /owe composer so the client that
// submits and the route that accepts can't drift. Still mirrored inline in
// HomeClient's HandleField.
import { validHandle } from "@/lib/iou";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import type { IdentityProvider } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDERS: IdentityProvider[] = ["x", "discord", "email"];
const MAX_PARTICIPANTS = 20;

export async function POST(request: Request) {
  const ip = callerIp(request);
  if (!(await checkResolveIpLimit(ip))) {
    return Response.json({ error: "Too many handle lookups. Wait a minute." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    participants?: { provider?: unknown; handle?: unknown }[];
    mint?: unknown;
  } | null;
  const rows = body?.participants;
  if (!Array.isArray(rows) || rows.length === 0) {
    return Response.json({ error: "participants required" }, { status: 400 });
  }
  if (rows.length > MAX_PARTICIPANTS) {
    return Response.json({ error: "too many participants" }, { status: 400 });
  }
  const clean: { provider: IdentityProvider; handle: string }[] = [];
  for (const r of rows) {
    if (typeof r?.provider !== "string" || !PROVIDERS.includes(r.provider as IdentityProvider)) {
      return Response.json({ error: "invalid provider" }, { status: 400 });
    }
    if (typeof r?.handle !== "string" || !validHandle(r.provider as IdentityProvider, r.handle)) {
      return Response.json({ error: `invalid handle for ${r.provider}` }, { status: 400 });
    }
    clean.push({ provider: r.provider as IdentityProvider, handle: r.handle });
  }

  // Opt-in, and only a literal false opts out: every caller that exists today
  // sends no `mint` at all and must keep getting an address for every row.
  const mint = body?.mint !== false;

  try {
    if (!mint) {
      // Read-only, so unlike resolveParticipants' deliberately sequential walk
      // there is no race to mint the same handle twice — these can all go at once.
      const resolved = await Promise.all(
        clean.map(async (row) => {
          // Normalize ONCE and look up the same string we report. validHandle
          // trims before matching, so " alice " reaches here untrimmed, and
          // getUserByProviderHandle does not trim — the raw form would miss a
          // real user's row, answer null, and escrow money away from someone who
          // already has a wallet. getPendingWallet normalizes internally, so the
          // miss would land only on the user half and look like "never signed in".
          const handle = normalizePendingHandle(row.handle);
          return {
            provider: row.provider,
            // Normalized, exactly as the minting path returns it: one route, one
            // handle contract, so a caller keying a map by handle can't drift.
            handle,
            address: await lookupParticipantAddress(row.provider, handle),
          };
        }),
      );
      return Response.json({ resolved });
    }
    const resolved = await resolveParticipants(clean);
    return Response.json({ resolved });
  } catch (err) {
    const message = err instanceof Error ? err.message : "resolve failed";
    const status = /not configured/i.test(message) ? 503 : 500;
    return Response.json({ error: message }, { status });
  }
}

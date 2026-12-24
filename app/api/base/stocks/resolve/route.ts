import { getAddress, isAddress } from "viem";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/session";
import { BASE_STOCK_ESCROW_ADDRESS, isStockEscrowConfigured } from "@/lib/stock-escrow";
import { getUserByProviderHandle } from "@/lib/users-repo";
import type { AccountProvider } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_PROVIDERS: AccountProvider[] = ["x", "discord", "email"];

/**
 * Resolve a stock transfer recipient on Base:
 *  - Direct 0x EVM address -> checksummed immediately.
 *  - Registered Splitsy social handle (x / discord / google / email) ->
 *    resolves ONLY to an already-provisioned user wallet.
 *
 * Security invariant: unlike Arc USDC IOUs, tokenized stocks are NEVER
 * pre-minted into unclaimed wallets or Arc HandleEscrow. If the handle has not
 * signed into Splitsy yet, we refuse cleanly so no B20 securities get stranded.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) {
    return Response.json({ error: "Sign in to resolve a Splitsy handle." }, { status: 401 });
  }

  const allowed = await checkResolveIpLimit(callerIp(request));
  if (!allowed) {
    return Response.json({ error: "Too many lookups — wait a moment and try again." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    provider?: unknown;
    query?: unknown;
  } | null;

  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 160) {
    return Response.json({ error: "Enter a Base 0x address or a Splitsy handle." }, { status: 400 });
  }

  if (isAddress(query)) {
    const checksummed = getAddress(query);
    return Response.json({
      kind: "address",
      address: checksummed,
      label: checksummed,
      self: user.wallet_address?.toLowerCase() === checksummed.toLowerCase(),
    });
  }

  const provider =
    typeof body?.provider === "string" && ALLOWED_PROVIDERS.includes(body.provider as AccountProvider)
      ? (body.provider as AccountProvider)
      : query.includes("@") && query.includes(".") && !query.startsWith("@")
        ? "email"
        : "x";

  const cleanHandle = query.replace(/^@+/, "").trim();
  if (!cleanHandle || cleanHandle.length > 100) {
    return Response.json({ error: "Enter a valid handle or 0x address." }, { status: 400 });
  }

  const found = await getUserByProviderHandle(provider, cleanHandle).catch(() => null);
  if (!found || !found.wallet_address || !isAddress(found.wallet_address)) {
    if (isStockEscrowConfigured()) {
      const label = provider === "email" ? cleanHandle : `@${cleanHandle}`;
      return Response.json({
        kind: "escrow",
        address: BASE_STOCK_ESCROW_ADDRESS,
        provider,
        handle: cleanHandle.toLowerCase(),
        label,
        escrowAddress: BASE_STOCK_ESCROW_ADDRESS,
        self: false,
      });
    }
    return Response.json(
      {
        error: `No active Splitsy wallet found for ${provider === "email" ? cleanHandle : `@${cleanHandle}`} (${provider}). Deploy StockHandleEscrow on Base to escrow for unregistered handles.`,
      },
      { status: 404 },
    );
  }

  const checksummed = getAddress(found.wallet_address);
  return Response.json({
    kind: "handle",
    address: checksummed,
    provider: found.provider,
    handle: found.handle,
    name: found.name,
    avatarUrl: found.avatar_url,
    label: found.provider === "email" ? found.handle : `@${found.handle}`,
    self: user.wallet_address?.toLowerCase() === checksummed.toLowerCase(),
  });
}

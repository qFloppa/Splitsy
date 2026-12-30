import { formatUnits } from "viem";
import { getSessionUser } from "@/lib/session";
import { getUsdcBalanceOnchain } from "@/lib/arc-read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed-in wallet's Arc USDC balance, for native clients that cannot read
// the chain directly through wagmi. Same data XAuthControl reads client-side.
export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }
  if (!user.wallet_address) {
    return Response.json({ balance: "0.00" });
  }
  try {
    const raw = await getUsdcBalanceOnchain(user.wallet_address as `0x${string}`);
    return Response.json({ balance: Number(formatUnits(raw, 6)).toFixed(2) });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not read balance." },
      { status: 502 },
    );
  }
}

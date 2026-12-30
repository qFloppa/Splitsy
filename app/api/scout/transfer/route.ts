import { getScoutGateway } from "@/lib/scout/wallet";
import { callerIp, checkResolveIpLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Resolves a Gateway transfer id to its settlement tx. A nanopayment is batched,
// so at payment time it has only an id — the on-chain hash appears once its batch
// lands (minutes later). The UI polls this to upgrade "batched abc123" into a
// real explorer link.
export async function GET(request: Request) {
  if (!(await checkResolveIpLimit(callerIp(request)))) {
    return Response.json({ error: "Too many transfer lookups. Wait a minute." }, { status: 429 });
  }

  const id = new URL(request.url).searchParams.get("id")?.trim();
  if (!id || id.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    return Response.json({ error: "Valid transfer id is required." }, { status: 400 });
  }

  try {
    const transfer = await getScoutGateway().getTransferById(id);
    return Response.json({
      id: transfer.id,
      status: transfer.status,
      txHash: (transfer as { txHash?: string }).txHash ?? null,
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Transfer lookup failed." },
      { status: 502 },
    );
  }
}

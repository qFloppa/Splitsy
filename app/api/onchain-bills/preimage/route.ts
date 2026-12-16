import { after } from "next/server";
import { createPublicClient, http } from "viem";
import { REGISTRY_ADDRESS } from "@/lib/arc-read";
import { triggerAutopay } from "@/lib/autopay-trigger";
import { getOnchainBillPreimage, publishOnchainBillPreimage } from "@/lib/onchain-bill-preimage-repo";
import { isShareToken } from "@/lib/pay-link";
import { ARC } from "@/lib/arc-chain";
import { callerIp, checkPreimageIpLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RECEIPT_BYTES = 12 * 1024 * 1024;
const MAX_RECEIPT_BASE64_CHARS = Math.ceil((MAX_RECEIPT_BYTES * 4) / 3) + 16;

function isSupportedImageBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  // JPEG (FF D8 FF)
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // PNG (89 50 4E 47 0D 0A 1A 0A)
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return true;
  // GIF (GIF87a / GIF89a)
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
  // WebP (RIFF....WEBP)
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return true;
  // HEIC/HEIF/AVIF (ISO BMFF "ftyp" box at offset 4)
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return true;
  return false;
}

// Minimal read-only view of BillSplitRegistry.getBill — just enough to pull the
// committed metadataHash the server validates a submitted preimage against.
const getBillAbi = [
  {
    type: "function",
    name: "getBill",
    stateMutability: "view",
    inputs: [{ name: "billId", type: "uint256" }],
    outputs: [
      { name: "splitter", type: "address" },
      { name: "metadataHash", type: "bytes32" },
      { name: "totalOwed", type: "uint256" },
      { name: "totalPaid", type: "uint256" },
      { name: "claimed", type: "uint256" },
      // dueDate/escrowUntilFull are part of getBill since registry v2 — omitting
      // them made every decode fail, so every publish from the browser-wallet
      // creation path 502'd and left the bill with no preimage row at all.
      { name: "dueDate", type: "uint64" },
      { name: "escrowUntilFull", type: "bool" },
      { name: "participantList", type: "address[]" },
    ],
  },
] as const;

const publicClient = createPublicClient({
  chain: ARC.chain,
  transport: http(ARC.rpcUrl),
});

function isAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

function isBillId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]+$/.test(value);
}

// GET /api/onchain-bills/preimage?registry=0x..&billId=5 → the published preimage
// (the payer's browser re-hashes it against the chain). 404 when unpublished.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const registry = url.searchParams.get("registry");
  const billId = url.searchParams.get("billId");
  if (!isAddress(registry) || !isBillId(billId)) {
    return Response.json({ error: "registry and billId are required" }, { status: 400 });
  }

  const preimage = await getOnchainBillPreimage(registry, billId);
  if (!preimage) {
    return Response.json({ error: "not_published" }, { status: 404 });
  }
  return Response.json({ preimage });
}

// POST /api/onchain-bills/preimage — the creator publishes a bill's plaintext
// details right after createBill. The server reads the real metadataHash from
// Arc and refuses to store anything that doesn't match, so a stored record is
// always genuine.
export async function POST(request: Request) {
  const ip = callerIp(request);
  if (!(await checkPreimageIpLimit(ip))) {
    return Response.json({ error: "Too many publish requests. Wait a minute." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    registryAddress?: unknown;
    billId?: unknown;
    merchant?: unknown;
    currency?: unknown;
    total?: unknown;
    participantLabels?: unknown;
    participantProviders?: unknown;
    receiptHash?: unknown;
    receiptImageBase64?: unknown;
    dueDate?: unknown;
    shareToken?: unknown;
  } | null;
  if (!body) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const {
    registryAddress,
    billId,
    merchant,
    currency,
    total,
    participantLabels,
    participantProviders,
    receiptHash,
    receiptImageBase64,
    dueDate,
    shareToken,
  } = body;
  if (!isAddress(registryAddress) || !isBillId(billId)) {
    return Response.json({ error: "registryAddress and billId are required" }, { status: 400 });
  }
  // Only accept preimages for this deployment's BillSplitRegistry; refusing
  // arbitrary contract addresses prevents attackers from using a mock contract
  // to upload arbitrary files to Supabase Storage.
  if (registryAddress.toLowerCase() !== REGISTRY_ADDRESS.toLowerCase()) {
    return Response.json({ error: "Unsupported registry address" }, { status: 400 });
  }
  if (
    typeof merchant !== "string" ||
    typeof currency !== "string" ||
    typeof total !== "number" ||
    !Number.isFinite(total) ||
    !Array.isArray(participantLabels) ||
    !participantLabels.every((label) => typeof label === "string") ||
    typeof receiptHash !== "string" ||
    (receiptImageBase64 !== undefined && typeof receiptImageBase64 !== "string")
  ) {
    return Response.json({ error: "Invalid bill fields" }, { status: 400 });
  }
  // Optional due date: a positive integer Unix timestamp (seconds), or absent/0
  // for "no due date". Reject anything else so a malformed value can't slip into
  // the commitment the payer will re-hash.
  if (
    dueDate !== undefined &&
    (typeof dueDate !== "number" || !Number.isInteger(dueDate) || dueDate < 0)
  ) {
    return Response.json({ error: "Invalid due date" }, { status: 400 });
  }
  const normalizedDueDate = typeof dueDate === "number" && dueDate > 0 ? dueDate : undefined;
  // Optional public share link. Rejected outright rather than silently dropped
  // when malformed: the creator's UI has already shown them the link, so a
  // quietly-discarded token would hand them a URL that 404s forever.
  if (shareToken !== undefined && !isShareToken(shareToken)) {
    return Response.json({ error: "Invalid share token" }, { status: 400 });
  }
  // Display/analytics only (never hashed), so a bad value is dropped rather than
  // rejected — but a wrong-length array would mis-attribute identities, so it
  // must line up with the labels it annotates.
  const providers =
    Array.isArray(participantProviders) &&
    participantProviders.length === participantLabels.length &&
    participantProviders.every((p) => typeof p === "string")
      ? (participantProviders as string[])
      : undefined;
  // A committed receiptHash requires the image bytes to store; "" requires none.
  if (Boolean(receiptHash) !== Boolean(receiptImageBase64)) {
    return Response.json({ error: "receiptHash and receiptImageBase64 must be provided together" }, { status: 400 });
  }
  if (receiptImageBase64 && receiptImageBase64.length > MAX_RECEIPT_BASE64_CHARS) {
    return Response.json({ error: "Receipt image is too large (max 12 MB)." }, { status: 413 });
  }
  const receiptBytes = receiptImageBase64 ? new Uint8Array(Buffer.from(receiptImageBase64, "base64")) : null;
  if (receiptBytes) {
    if (receiptBytes.byteLength > MAX_RECEIPT_BYTES) {
      return Response.json({ error: "Receipt image is too large (max 12 MB)." }, { status: 413 });
    }
    if (!isSupportedImageBytes(receiptBytes)) {
      return Response.json({ error: "Receipt attachment must be a valid image (JPEG, PNG, WebP, GIF, or HEIC)." }, { status: 400 });
    }
  }

  // Read the committed hash straight from Arc — never trust a client-sent hash.
  let onchainHash: `0x${string}`;
  try {
    const bill = await publicClient.readContract({
      address: registryAddress as `0x${string}`,
      abi: getBillAbi,
      functionName: "getBill",
      args: [BigInt(billId)],
    });
    onchainHash = bill[1];
  } catch {
    return Response.json({ error: "Could not read the bill from Arc." }, { status: 502 });
  }

  try {
    await publishOnchainBillPreimage(
      { registryAddress, billId, merchant, currency, total, participantLabels, participantProviders: providers, receiptHash, dueDate: normalizedDueDate, shareToken: shareToken as string | undefined },
      onchainHash,
      receiptBytes,
    );
  } catch (err) {
    // A mismatch is a client error (wrong details), not a server fault.
    const message = err instanceof Error ? err.message : "Failed to publish";
    const status = message.includes("does not match") ? 409 : 500;
    return Response.json({ error: message }, { status });
  }

  // The browser-wallet creation path lands here, and only here does the bill
  // become verifiable — the BillCreated webhook woke the agent before this row
  // existed and it skipped as `unverifiable`. Wake it again now that it can
  // actually check. Guarded on the registry the agent reads: it resolves the
  // bill by id alone, so a preimage for the legacy registry would send it to
  // decide on a different bill wearing the same number.
  if (registryAddress.toLowerCase() === REGISTRY_ADDRESS.toLowerCase()) {
    const origin = new URL(request.url).origin;
    after(() => triggerAutopay(origin, billId));
  }
  return Response.json({ ok: true });
}

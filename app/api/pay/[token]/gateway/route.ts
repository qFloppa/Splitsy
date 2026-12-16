export const runtime = "nodejs";

// Disabled: this legacy MVP endpoint moved funds from the server-owned
// `gateway-settler` wallet without authentication or on-chain bill verification.
// Browser Gateway payments use the client-signed path instead.
export async function POST() {
  return Response.json(
    { error: "This Gateway endpoint has been disabled." },
    { status: 410 },
  );
}

// Pure ABI, EIP-712 domain/types, and address resolution for Base's
// StockHandleEscrow contract. Importable by both Next.js and `node --test`.
import { decodeErrorResult, encodeFunctionData, isAddress, parseAbi, zeroAddress } from "viem";
import { forBaseNetwork } from "./base-chain.ts";
import { handleHash, RELEASE_TYPES } from "./handle-escrow.ts";

export { handleHash, RELEASE_TYPES };

function resolveAddress(raw: string | undefined): `0x${string}` {
  const trimmed = raw?.trim() ?? "";
  return isAddress(trimmed) ? (trimmed as `0x${string}`) : zeroAddress;
}

// Same slot rule as Arc's HandleEscrow: unsuffixed = Base Sepolia testnet,
// `_MAINNET` = Base Mainnet, and mainnet NEVER falls back to testnet.
export const BASE_STOCK_ESCROW_ADDRESS: `0x${string}` = forBaseNetwork(
  resolveAddress(process.env.NEXT_PUBLIC_BASE_STOCK_ESCROW_ADDRESS_MAINNET),
  resolveAddress(process.env.NEXT_PUBLIC_BASE_STOCK_ESCROW_ADDRESS),
);

export function isStockEscrowConfigured(): boolean {
  return BASE_STOCK_ESCROW_ADDRESS !== zeroAddress;
}

export const STOCK_HANDLE_ESCROW_ABI = parseAbi([
  "error InvalidToken()",
  "error InvalidAmount()",
  "error FeeOnTransferNotSupported()",
  "error InvalidConfiguration()",
  "error InvalidRecipient()",
  "error NoSuchDeposit(uint256 id)",
  "error DepositExpired(uint256 id, uint64 expiresAt)",
  "error DailyLimitExceeded(uint256 available)",
  "error NotDepositor(uint256 id, address caller)",
  "error BadSignature()",
  "error SignatureExpired()",
  "error SafeERC20FailedOperation(address token)",
  "error ReentrancyGuardReentrantCall()",
  "function deposit(address token, bytes32 handleHash, uint256 amount) returns (uint256)",
  "function release(uint256 id, address to, uint256 deadline, bytes signature)",
  "function reclaim(uint256 id)",
  "function deposits(uint256) view returns (address depositor, uint64 expiresAt, address token, bytes32 handleHash, uint256 amount)",
  "function holdWindow() view returns (uint256)",
  "function maxReleasesPerDay() view returns (uint128)",
  "function releasableNow() view returns (uint256)",
  "event Deposited(uint256 indexed id, address indexed depositor, address indexed token, bytes32 handleHash, uint256 amount, uint64 expiresAt)",
  "event Released(uint256 indexed id, address indexed token, address indexed to, uint256 amount)",
  "event Reclaimed(uint256 indexed id, address indexed token, address indexed depositor, uint256 amount)",
]);

export const encodeStockDeposit = (token: `0x${string}`, hash: `0x${string}`, rawAmount: bigint) =>
  encodeFunctionData({
    abi: STOCK_HANDLE_ESCROW_ABI,
    functionName: "deposit",
    args: [token, hash, rawAmount],
  });

export const encodeStockRelease = (
  id: bigint,
  to: `0x${string}`,
  deadline: bigint,
  signature: `0x${string}`,
) =>
  encodeFunctionData({
    abi: STOCK_HANDLE_ESCROW_ABI,
    functionName: "release",
    args: [id, to, deadline, signature],
  });

export const encodeStockReclaim = (id: bigint) =>
  encodeFunctionData({
    abi: STOCK_HANDLE_ESCROW_ABI,
    functionName: "reclaim",
    args: [id],
  });

export const stockReleaseDomain = (chainId: number, verifyingContract: `0x${string}`) =>
  ({ name: "Splitsy StockHandleEscrow", version: "1", chainId, verifyingContract }) as const;

export function stockEscrowRevertReason(err: unknown): string | null {
  const walk = (err as { walk?: (fn: (e: unknown) => boolean) => unknown })?.walk;
  if (typeof walk !== "function") return null;

  const carrier = walk.call(err, (e) => typeof (e as { data?: unknown })?.data === "string") as {
    data?: string;
  } | null;

  const data = carrier?.data;
  if (!data || data.length < 10) return null;

  try {
    const { errorName, args } = decodeErrorResult({
      abi: STOCK_HANDLE_ESCROW_ABI,
      data: data as `0x${string}`,
    });
    return args?.length ? `${errorName}(${args.join(", ")})` : errorName;
  } catch {
    return null;
  }
}

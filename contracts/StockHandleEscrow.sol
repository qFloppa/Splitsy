// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IERC20} from "./interfaces/IERC20.sol";
import {SafeERC20} from "./libraries/SafeERC20.sol";
import {ReentrancyGuard} from "./security/ReentrancyGuard.sol";

/// @title StockHandleEscrow
/// @author Splitsy
/// @notice Holds Base B20 tokenized stocks (or standard ERC-20 tokens) for a
///         social handle that has no Splitsy wallet yet, until they sign in.
/// @dev Multi-token counterpart to {HandleEscrow} for Base. Preserves every
///      security invariant of {HandleEscrow}:
///      - Immutable `attester` with no owner and no setter.
///      - Immutable `holdWindow` (max 365 days) so deposits expire to
///        reclaim-only automatically.
///      - Immutable rolling 24h `maxReleasesPerDay` count ceiling (count-based
///        because held tokens have differing share prices and decimals).
///      - Unconditional {reclaim} by the depositor at any time, exempt from
///        both expiry and daily ceiling — essential for B20 tokens where a
///        recipient may be restricted by an onchain compliance policy.
///      - Exact-transfer check (`received == amount`) rejecting fee-on-transfer
///        tokens so recorded balances always match actual custody.
contract StockHandleEscrow is ReentrancyGuard {
  using SafeERC20 for IERC20;

  /// @notice A token deposit waiting for its recipient to sign in.
  /// @param depositor Who deposited, and the only address that may {reclaim}.
  /// @param expiresAt Unix seconds after which {release} is refused.
  /// @param token ERC-20 / B20 token contract address.
  /// @param handleHash Opaque `keccak256("<provider>:<handle>")` identifier.
  /// @param amount Raw token base units held (B20 stocks are non-rebasing).
  struct Deposit {
    address depositor;
    uint64 expiresAt;
    address token;
    bytes32 handleHash;
    uint256 amount;
  }

  error InvalidToken();
  error InvalidAmount();
  error FeeOnTransferNotSupported();
  error InvalidConfiguration();
  error InvalidRecipient();
  error NoSuchDeposit(uint256 id);
  error DepositExpired(uint256 id, uint64 expiresAt);
  error DailyLimitExceeded(uint256 available);
  error NotDepositor(uint256 id, address caller);
  error BadSignature();
  error SignatureExpired();

  event Deposited(
    uint256 indexed id,
    address indexed depositor,
    address indexed token,
    bytes32 handleHash,
    uint256 amount,
    uint64 expiresAt
  );
  event Released(uint256 indexed id, address indexed token, address indexed to, uint256 amount);
  event Reclaimed(uint256 indexed id, address indexed token, address indexed depositor, uint256 amount);

  /// @notice The key whose EIP-712 signature authorises a release. Immutable.
  address public immutable attester;
  /// @notice Seconds after deposit during which {release} is permitted.
  uint256 public immutable holdWindow;
  /// @notice Rolling 24h ceiling on number of {release} calls (scaled by 1e18 internally).
  uint128 public immutable maxReleasesPerDay;

  uint256 public constant MAX_HOLD_WINDOW = 365 days;
  uint256 private constant _COUNT_SCALE = 1e18;

  bytes32 public constant RELEASE_TYPEHASH = keccak256("Release(uint256 id,address to,uint256 deadline)");

  uint256 private constant _HALF_CURVE_ORDER =
    0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

  uint256 public nextDepositId = 1;

  /// @dev Rolling release bucket fill level in `_COUNT_SCALE` units.
  uint128 private _releasedScaled;
  uint64 private _lastReleaseAt;

  mapping(uint256 id => Deposit deposit) public deposits;

  constructor(address attester_, uint256 holdWindow_, uint128 maxReleasesPerDay_) {
    if (
      attester_ == address(0) ||
      holdWindow_ == 0 ||
      holdWindow_ > MAX_HOLD_WINDOW ||
      maxReleasesPerDay_ == 0 ||
      uint256(maxReleasesPerDay_) > type(uint128).max / _COUNT_SCALE
    ) {
      revert InvalidConfiguration();
    }
    attester = attester_;
    holdWindow = holdWindow_;
    maxReleasesPerDay = maxReleasesPerDay_;
  }

  /// @notice EIP-712 domain separator, domain-separated from Arc's HandleEscrow.
  function DOMAIN_SEPARATOR() public view returns (bytes32) {
    return keccak256(
      abi.encode(
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
        keccak256("Splitsy StockHandleEscrow"),
        keccak256("1"),
        block.chainid,
        address(this)
      )
    );
  }

  /// @notice Escrows `amount` raw units of `token` for whoever proves `handleHash`.
  function deposit(address token, bytes32 handleHash, uint256 amount) external nonReentrant returns (uint256 id) {
    if (token == address(0) || token.code.length == 0) {
      revert InvalidToken();
    }
    if (amount == 0) {
      revert InvalidAmount();
    }

    uint64 expiresAt = uint64(block.timestamp + holdWindow);
    id = nextDepositId++;

    deposits[id] = Deposit({
      depositor: msg.sender,
      expiresAt: expiresAt,
      token: token,
      handleHash: handleHash,
      amount: amount
    });

    emit Deposited(id, msg.sender, token, handleHash, amount, expiresAt);

    IERC20 asset = IERC20(token);
    uint256 beforeBal = asset.balanceOf(address(this));
    asset.safeTransferFrom(msg.sender, address(this), amount);
    uint256 afterBal = asset.balanceOf(address(this));
    if (afterBal < beforeBal || afterBal - beforeBal != amount) {
      revert FeeOnTransferNotSupported();
    }
  }

  /// @notice Releases deposit `id` to `to` using an attester EIP-712 signature.
  // slither-disable-next-line timestamp
  function release(uint256 id, address to, uint256 deadline, bytes calldata signature) external nonReentrant {
    if (to == address(0)) {
      revert InvalidRecipient();
    }
    if (block.timestamp > deadline) {
      revert SignatureExpired();
    }

    Deposit memory held = deposits[id];
    if (held.amount == 0) {
      revert NoSuchDeposit(id);
    }
    if (block.timestamp > held.expiresAt) {
      revert DepositExpired(id, held.expiresAt);
    }

    uint256 maxScaled = uint256(maxReleasesPerDay) * _COUNT_SCALE;
    uint256 currentScaled = _releaseBucketScaled();
    if (currentScaled + _COUNT_SCALE > maxScaled) {
      revert DailyLimitExceeded((maxScaled - currentScaled) / _COUNT_SCALE);
    }

    bytes32 structHash = keccak256(abi.encode(RELEASE_TYPEHASH, id, to, deadline));
    bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash));
    if (_recover(digest, signature) != attester) {
      revert BadSignature();
    }

    _releasedScaled = uint128(currentScaled + _COUNT_SCALE);
    _lastReleaseAt = uint64(block.timestamp);

    delete deposits[id];

    emit Released(id, held.token, to, held.amount);

    IERC20(held.token).safeTransfer(to, held.amount);
  }

  /// @notice Unconditionally returns a held deposit to its depositor.
  function reclaim(uint256 id) external nonReentrant {
    Deposit memory held = deposits[id];
    if (held.amount == 0) {
      revert NoSuchDeposit(id);
    }
    if (held.depositor != msg.sender) {
      revert NotDepositor(id, msg.sender);
    }

    delete deposits[id];

    emit Reclaimed(id, held.token, msg.sender, held.amount);

    IERC20(held.token).safeTransfer(msg.sender, held.amount);
  }

  /// @notice Whole releases remaining in the rolling 24h bucket right now.
  function releasableNow() external view returns (uint256 available) {
    uint256 maxScaled = uint256(maxReleasesPerDay) * _COUNT_SCALE;
    available = (maxScaled - _releaseBucketScaled()) / _COUNT_SCALE;
  }

  // slither-disable-next-line timestamp
  function _releaseBucketScaled() private view returns (uint256 released) {
    released = _releasedScaled;
    uint256 maxScaled = uint256(maxReleasesPerDay) * _COUNT_SCALE;
    uint256 refill = ((block.timestamp - _lastReleaseAt) * maxScaled) / 1 days;
    released = refill >= released ? 0 : released - refill;
  }

  function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
    if (signature.length != 65) {
      revert BadSignature();
    }

    bytes32 r = bytes32(signature[0:32]);
    bytes32 s = bytes32(signature[32:64]);
    uint8 v = uint8(signature[64]);

    if (uint256(s) > _HALF_CURVE_ORDER) {
      revert BadSignature();
    }
    if (v != 27 && v != 28) {
      revert BadSignature();
    }

    signer = ecrecover(digest, v, r, s);
    if (signer == address(0)) {
      revert BadSignature();
    }
  }
}

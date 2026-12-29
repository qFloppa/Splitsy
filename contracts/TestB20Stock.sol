// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IERC20} from "./interfaces/IERC20.sol";

/// @title TestB20Stock
/// @author Splitsy
/// @notice Base Sepolia test token implementing the ERC-20 + ERC-8056 B20Asset
///         interface (uiMultiplier, balanceOfUI, pause, and compliance blocklist)
///         so Splitsy's Base stock transfer & StockHandleEscrow flows can be
///         tested end-to-end on testnet before going live on Base Mainnet.
/// @dev TESTNET ONLY — never deploy to Base Mainnet.
contract TestB20Stock is IERC20 {
  uint256 public constant WAD = 1e18;
  uint8 public constant decimals = 8;
  uint256 public constant FAUCET_AMOUNT = 10 * 1e8; // 10 raw tokens per faucet call

  string public name;
  string public symbol;
  address public immutable admin;

  uint256 public totalSupply;
  uint256 private _uiMultiplier = WAD;
  bool public transfersPaused;

  mapping(address account => uint256 balance) public balanceOf;
  mapping(address owner => mapping(address spender => uint256 amount)) public allowance;
  mapping(address account => bool isBlocked) public blocked;

  error Unauthorized();
  error TransfersPaused();
  error PolicyBlocked(address account);
  error InsufficientBalance();
  error InsufficientAllowance();
  error InvalidMultiplier();
  error InvalidAddress();

  event Transfer(address indexed from, address indexed to, uint256 value);
  event Approval(address indexed owner, address indexed spender, uint256 value);
  event UIMultiplierUpdated(uint256 oldMultiplier, uint256 newMultiplier);

  modifier onlyAdmin() {
    if (msg.sender != admin) revert Unauthorized();
    _;
  }

  constructor(string memory name_, string memory symbol_, uint256 initialMultiplierWad_) {
    if (initialMultiplierWad_ == 0) revert InvalidMultiplier();
    name = name_;
    symbol = symbol_;
    admin = msg.sender;
    _uiMultiplier = initialMultiplierWad_;
  }

  // ── ERC-8056 / B20Asset UI Multiplier views ───────────────────────────────

  function uiMultiplier() external view returns (uint256) {
    return _uiMultiplier;
  }

  function multiplier() external view returns (uint256) {
    return _uiMultiplier;
  }

  function balanceOfUI(address account) external view returns (uint256) {
    return (balanceOf[account] * _uiMultiplier) / WAD;
  }

  function scaledBalanceOf(address account) external view returns (uint256) {
    return (balanceOf[account] * _uiMultiplier) / WAD;
  }

  function totalSupplyUI() external view returns (uint256) {
    return (totalSupply * _uiMultiplier) / WAD;
  }

  function toUIAmount(uint256 rawAmount) external view returns (uint256) {
    return (rawAmount * _uiMultiplier) / WAD;
  }

  function fromUIAmount(uint256 uiAmount) external view returns (uint256) {
    return (uiAmount * WAD) / _uiMultiplier;
  }

  // ── ERC-20 standard ───────────────────────────────────────────────────────

  function approve(address spender, uint256 value) external returns (bool) {
    // Mirrors B20 spec: approve() is intentionally NOT policy-gated.
    allowance[msg.sender][spender] = value;
    emit Approval(msg.sender, spender, value);
    return true;
  }

  function transfer(address to, uint256 value) external returns (bool) {
    _transfer(msg.sender, to, value);
    return true;
  }

  function transferFrom(address from, address to, uint256 value) external returns (bool) {
    uint256 allowed = allowance[from][msg.sender];
    if (allowed < value) revert InsufficientAllowance();
    if (allowed != type(uint256).max) {
      allowance[from][msg.sender] = allowed - value;
    }
    _transfer(from, to, value);
    return true;
  }

  // ── Testnet mint / faucet / admin controls ────────────────────────────────

  function mint(address to, uint256 rawAmount) external onlyAdmin {
    if (to == address(0)) revert InvalidAddress();
    totalSupply += rawAmount;
    balanceOf[to] += rawAmount;
    emit Transfer(address(0), to, rawAmount);
  }

  function faucet() external {
    totalSupply += FAUCET_AMOUNT;
    balanceOf[msg.sender] += FAUCET_AMOUNT;
    emit Transfer(address(0), msg.sender, FAUCET_AMOUNT);
  }

  function setUIMultiplier(uint256 newMultiplierWad) external onlyAdmin {
    if (newMultiplierWad == 0) revert InvalidMultiplier();
    uint256 old = _uiMultiplier;
    _uiMultiplier = newMultiplierWad;
    emit UIMultiplierUpdated(old, newMultiplierWad);
  }

  function setTransfersPaused(bool paused) external onlyAdmin {
    transfersPaused = paused;
  }

  function setBlocked(address account, bool isBlocked) external onlyAdmin {
    blocked[account] = isBlocked;
  }

  function _transfer(address from, address to, uint256 value) internal {
    if (to == address(0)) revert InvalidAddress();
    if (transfersPaused) revert TransfersPaused();
    if (blocked[from]) revert PolicyBlocked(from);
    if (blocked[to]) revert PolicyBlocked(to);

    uint256 bal = balanceOf[from];
    if (bal < value) revert InsufficientBalance();
    balanceOf[from] = bal - value;
    balanceOf[to] += value;
    emit Transfer(from, to, value);
  }
}

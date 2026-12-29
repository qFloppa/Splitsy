// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "./test/Test.sol";
import {StockHandleEscrow} from "./StockHandleEscrow.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {FeeOnTransferUSDC} from "./mocks/FeeOnTransferUSDC.sol";

contract StockHandleEscrowTest is Test {
  StockHandleEscrow internal escrow;
  MockUSDC internal stockA;
  MockUSDC internal stockB;
  FeeOnTransferUSDC internal feeToken;

  uint256 internal constant ATTESTER_PK = 0xA11CE;
  address internal attester;
  address internal alice = address(0x1111);
  address internal bob = address(0x2222);
  address internal relayer = address(0x3333);

  uint256 internal constant HOLD_WINDOW = 30 days;
  uint128 internal constant MAX_RELEASES_PER_DAY = 2;
  bytes32 internal constant BOB_HANDLE = keccak256("x:bob");

  function setUp() public {
    attester = vm.addr(ATTESTER_PK);
    stockA = new MockUSDC();
    stockB = new MockUSDC();
    feeToken = new FeeOnTransferUSDC(100); // 1% fee
    escrow = new StockHandleEscrow(attester, HOLD_WINDOW, MAX_RELEASES_PER_DAY);

    stockA.mint(alice, 1_000e8);
    stockB.mint(alice, 1_000e8);
    feeToken.mint(alice, 1_000e8);

    vm.prank(alice);
    stockA.approve(address(escrow), type(uint256).max);
    vm.prank(alice);
    stockB.approve(address(escrow), type(uint256).max);
    vm.prank(alice);
    feeToken.approve(address(escrow), type(uint256).max);
  }

  function _signRelease(uint256 pk, uint256 id, address to, uint256 deadline) internal view returns (bytes memory) {
    bytes32 structHash = keccak256(abi.encode(escrow.RELEASE_TYPEHASH(), id, to, deadline));
    bytes32 digest = keccak256(abi.encodePacked("\x19\x01", escrow.DOMAIN_SEPARATOR(), structHash));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
    return abi.encodePacked(r, s, v);
  }

  function test_DepositAndReleaseMultipleTokens() public {
    vm.prank(alice);
    uint256 idA = escrow.deposit(address(stockA), BOB_HANDLE, 150_000_000);
    vm.prank(alice);
    uint256 idB = escrow.deposit(address(stockB), BOB_HANDLE, 250_000_000);

    uint256 deadline = block.timestamp + 600;
    bytes memory sigA = _signRelease(ATTESTER_PK, idA, bob, deadline);
    bytes memory sigB = _signRelease(ATTESTER_PK, idB, bob, deadline);

    vm.prank(relayer);
    escrow.release(idA, bob, deadline, sigA);
    vm.prank(relayer);
    escrow.release(idB, bob, deadline, sigB);

    assertEq(stockA.balanceOf(bob), 150_000_000);
    assertEq(stockB.balanceOf(bob), 250_000_000);
    assertEq(escrow.releasableNow(), 0);
  }

  function test_RejectsFeeOnTransferAndEOAToken() public {
    vm.prank(alice);
    vm.expectRevert(StockHandleEscrow.FeeOnTransferNotSupported.selector);
    escrow.deposit(address(feeToken), BOB_HANDLE, 100_000_000);

    vm.prank(alice);
    vm.expectRevert(StockHandleEscrow.InvalidToken.selector);
    escrow.deposit(bob, BOB_HANDLE, 100_000_000);
  }

  function test_UnconditionalReclaimEvenAfterExpiry() public {
    vm.prank(alice);
    uint256 id = escrow.deposit(address(stockA), BOB_HANDLE, 50_000_000);

    // Advance past hold window — release must fail, reclaim must still succeed
    vm.warp(block.timestamp + HOLD_WINDOW + 1);
    uint256 deadline = block.timestamp + 600;
    bytes memory sig = _signRelease(ATTESTER_PK, id, bob, deadline);

    vm.expectRevert(abi.encodeWithSelector(StockHandleEscrow.DepositExpired.selector, id, uint64(block.timestamp - 1)));
    escrow.release(id, bob, deadline, sig);

    vm.prank(bob);
    vm.expectRevert(abi.encodeWithSelector(StockHandleEscrow.NotDepositor.selector, id, bob));
    escrow.reclaim(id);

    uint256 before = stockA.balanceOf(alice);
    vm.prank(alice);
    escrow.reclaim(id);
    assertEq(stockA.balanceOf(alice), before + 50_000_000);
  }

  function test_RollingDailyReleaseCountLimitAndRefill() public {
    vm.prank(alice);
    uint256 id1 = escrow.deposit(address(stockA), BOB_HANDLE, 10_000_000);
    vm.prank(alice);
    uint256 id2 = escrow.deposit(address(stockA), BOB_HANDLE, 10_000_000);
    vm.prank(alice);
    uint256 id3 = escrow.deposit(address(stockA), BOB_HANDLE, 10_000_000);

    uint256 deadline = block.timestamp + 2 days;
    escrow.release(id1, bob, deadline, _signRelease(ATTESTER_PK, id1, bob, deadline));
    escrow.release(id2, bob, deadline, _signRelease(ATTESTER_PK, id2, bob, deadline));

    // Third release in same instant must hit DailyLimitExceeded
    bytes memory sig3 = _signRelease(ATTESTER_PK, id3, bob, deadline);
    vm.expectRevert(abi.encodeWithSelector(StockHandleEscrow.DailyLimitExceeded.selector, 0));
    escrow.release(id3, bob, deadline, sig3);

    // After 12 hours (half a day with max 2/day = 1 slot refilled), third succeeds
    vm.warp(block.timestamp + 12 hours);
    escrow.release(id3, bob, deadline, _signRelease(ATTESTER_PK, id3, bob, deadline));
    assertEq(stockA.balanceOf(bob), 30_000_000);
  }

  function test_RejectsBadSignatureAndReplay() public {
    vm.prank(alice);
    uint256 id = escrow.deposit(address(stockA), BOB_HANDLE, 10_000_000);

    uint256 deadline = block.timestamp + 600;
    bytes memory wrongSig = _signRelease(0xBEEF, id, bob, deadline);
    vm.expectRevert(StockHandleEscrow.BadSignature.selector);
    escrow.release(id, bob, deadline, wrongSig);

    bytes memory goodSig = _signRelease(ATTESTER_PK, id, bob, deadline);
    escrow.release(id, bob, deadline, goodSig);

    vm.expectRevert(abi.encodeWithSelector(StockHandleEscrow.NoSuchDeposit.selector, id));
    escrow.release(id, bob, deadline, goodSig);
  }

  function test_RejectsMalleableHighSSignature() public {
    vm.prank(alice);
    uint256 id = escrow.deposit(address(stockA), BOB_HANDLE, 10_000_000);

    uint256 deadline = block.timestamp + 600;
    bytes32 structHash = keccak256(abi.encode(escrow.RELEASE_TYPEHASH(), id, bob, deadline));
    bytes32 digest = keccak256(abi.encodePacked("\x19\x01", escrow.DOMAIN_SEPARATOR(), structHash));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(ATTESTER_PK, digest);

    uint256 curveOrder = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    bytes32 malleableS = bytes32(curveOrder - uint256(s));
    uint8 malleableV = v == 27 ? 28 : 27;
    bytes memory malleableSig = abi.encodePacked(r, malleableS, malleableV);

    vm.expectRevert(StockHandleEscrow.BadSignature.selector);
    escrow.release(id, bob, deadline, malleableSig);

    // Original low-s signature still succeeds
    escrow.release(id, bob, deadline, abi.encodePacked(r, s, v));
    assertEq(stockA.balanceOf(bob), 10_000_000);
  }
}

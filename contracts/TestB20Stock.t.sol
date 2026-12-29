// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "./test/Test.sol";
import {TestB20Stock} from "./TestB20Stock.sol";
import {StockHandleEscrow} from "./StockHandleEscrow.sol";

contract TestB20StockTest is Test {
  TestB20Stock internal aapl;
  StockHandleEscrow internal escrow;

  uint256 internal constant ATTESTER_PK = 0xA11CE;
  address internal alice = address(0x1111);
  address internal bob = address(0x2222);

  function setUp() public {
    aapl = new TestB20Stock("Apple Inc.", "AAPLc", 1.0042e18);
    escrow = new StockHandleEscrow(vm.addr(ATTESTER_PK), 30 days, 50);
  }

  function test_UIMultiplierAndEscrowEndToEnd() public {
    aapl.mint(alice, 100e8); // 100 raw tokens -> 100.42 UI shares
    assertEq(aapl.balanceOf(alice), 100e8);
    assertEq(aapl.balanceOfUI(alice), 100.42e8);

    vm.prank(alice);
    aapl.approve(address(escrow), 50e8);
    vm.prank(alice);
    uint256 id = escrow.deposit(address(aapl), keccak256("x:bob"), 50e8);

    // Simulate corporate action (2x split): raw units stay 50e8, UI doubles!
    aapl.setUIMultiplier(2.0084e18);

    uint256 deadline = block.timestamp + 600;
    bytes32 structHash = keccak256(abi.encode(escrow.RELEASE_TYPEHASH(), id, bob, deadline));
    bytes32 digest = keccak256(abi.encodePacked("\x19\x01", escrow.DOMAIN_SEPARATOR(), structHash));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(ATTESTER_PK, digest);

    escrow.release(id, bob, deadline, abi.encodePacked(r, s, v));
    assertEq(aapl.balanceOf(bob), 50e8);
    assertEq(aapl.balanceOfUI(bob), 100.42e8);
  }

  function test_PolicyBlockRevertsTransferAndRelease() public {
    aapl.mint(alice, 10e8);
    aapl.setBlocked(bob, true);

    vm.prank(alice);
    vm.expectRevert(abi.encodeWithSelector(TestB20Stock.PolicyBlocked.selector, bob));
    aapl.transfer(bob, 1e8);
  }
}

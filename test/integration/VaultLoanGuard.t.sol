// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProductDiamondFixture, TestUSDC} from "./ProductDiamondFixture.sol";
import {ILoans} from "../../src/loans/ILoans.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {Vm} from "forge-std/Vm.sol";

contract ClaimDuringTransfer is TestUSDC {
    function transferFrom(address _from, address _to, uint256 _amount) public override returns (bool transferred_) {
        // With no claim the normal loans entry point returns zero. During a deposit it must reject this callback.
        ILoans(_to).claim(_from);
        return super.transferFrom(_from, _to, _amount);
    }
}

contract VaultLoanGuardTest is ProductDiamondFixture {
    address internal seed = address(0xAA);
    address internal spender = address(0xBB);
    SeedVault internal vault;

    function setUp() public {
        address product = deployProduct(address(this));
        vault = SeedVault(product);
        vault.setSeed(seed, true);
        TOKEN.issue(seed, 10);
        vm.prank(seed);
        TOKEN.approve(product, 10);
    }

    function testDepositHoldsGuardAcrossLoanFacet() public {
        assertEq(ILoans(address(vault)).claim(seed), 0);
        vm.etch(address(TOKEN), address(new ClaimDuringTransfer()).code);
        vm.prank(seed);
        vm.expectRevert(bytes4(keccak256("ReentrancyGuardReentrantCall()")));
        vault.deposit(10, seed);
        assertEq(TOKEN.balanceOf(seed), 10);
        assertEq(vault.totalAssets(), 0);
    }

    function testDelegatedRedemptionPublishesOnlyActualAllowanceChanges() public {
        vm.startPrank(seed);
        vault.deposit(10, seed);
        vault.approve(spender, 3);
        vm.stopPrank();
        vm.recordLogs();
        vm.prank(spender);
        vault.redeem(1, seed, seed);
        assertEq(_allowanceChanges(2), 1);
        vm.prank(seed);
        vault.approve(spender, type(uint256).max);
        vm.recordLogs();
        vm.prank(spender);
        vault.redeem(1, seed, seed);
        assertEq(_allowanceChanges(type(uint256).max), 0);
    }

    function _allowanceChanges(uint256 _remaining) private returns (uint256 changes_) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(vault.allowance(seed, spender), _remaining);
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.emitter == address(vault) && l.topics[0] == keccak256("Approval(address,address,uint256)")) {
                assertEq(l.topics[1], bytes32(uint256(uint160(seed))));
                assertEq(l.topics[2], bytes32(uint256(uint160(spender))));
                assertEq(abi.decode(l.data, (uint256)), _remaining);
                ++changes_;
            }
        }
    }
}

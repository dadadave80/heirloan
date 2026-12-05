// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProductDiamondFixture} from "../integration/ProductDiamondFixture.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {ICreditTree} from "../../src/tree/ICreditTree.sol";
import {ILoans} from "../../src/loans/ILoans.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";
import {LendingHandler} from "./LendingHandler.sol";

contract LendingInvariantTest is ProductDiamondFixture {
    LendingHandler private driver;
    SeedVault private vault;
    ICreditTree private tree;
    ILoans private loans;

    function setUp() public {
        address implementation = deployProduct(address(this));
        vault = SeedVault(implementation);
        tree = ICreditTree(implementation);
        loans = ILoans(implementation);
        driver = new LendingHandler(implementation);
        vm.deal(address(driver), 10 ether);
        vault.setSeed(driver.actors(0), true);
        vault.setSeed(driver.actors(1), true);
        tree.configureLimits(type(uint128).max, type(uint128).max, type(uint128).max, 1 days);
        loans.configureSchedule(8, 900000, 3e8);
        loans.setPremiumTreasury(driver.TREASURY());
        vm.mockCall(
            address(0x16b),
            abi.encodeWithSelector(IHederaScheduleService.hasScheduleCapacity.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(0x16b),
            abi.encodeWithSelector(IHederaScheduleService.scheduleCall.selector),
            abi.encode(int64(22), address(0xaabb))
        );
        driver.seedForest();

        bytes4[] memory methods = new bytes4[](8);
        methods[0] = driver.deposit.selector;
        methods[1] = driver.withdraw.selector;
        methods[2] = driver.adjustEdge.selector;
        methods[3] = driver.borrow.selector;
        methods[4] = driver.repay.selector;
        methods[5] = driver.defaultLoan.selector;
        methods[6] = driver.claim.selector;
        methods[7] = driver.donate.selector;
        targetContract(address(driver));
        targetSelector(FuzzSelector(address(driver), methods));
    }

    struct AccountSums {
        uint256 base;
        uint256 earned;
        uint256 debt;
        uint256 limits;
        uint256 payables;
    }

    function _auditAccounts() private view returns (AccountSums memory sums_) {
        sums_.payables = loans.claimable(driver.TREASURY());
        for (uint256 index; index < 5; ++index) {
            address who = driver.actors(index);
            ICreditTree.Account memory a = tree.account(who);
            uint256 outgoing;
            for (uint256 child = 2; child < 5; ++child) {
                ICreditTree.Account memory other = tree.account(driver.actors(child));
                if (other.parent == who) outgoing += other.incoming;
            }
            assertEq(a.outgoing, outgoing);
            assertEq(a.limit, a.base + a.incoming + a.earned - outgoing);
            assertLe(a.debt, a.limit);
            assertEq(a.base, vault.balanceOf(who));
            if (a.activeLoan == 0) {
                assertEq(a.debt, 0);
            } else {
                ILoans.Loan memory l = loans.loan(a.activeLoan);
                assertEq(l.borrower, who);
                assertEq(uint8(l.status), uint8(ILoans.Status.Active));
                assertEq(l.principal, a.debt);
            }
            sums_.base += a.base;
            sums_.earned += a.earned;
            sums_.debt += a.debt;
            sums_.limits += a.limit;
            sums_.payables += loans.claimable(who);
        }
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 128
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_cashAndLimitsReconcileAfterEveryTransition() public view {
        (uint256 b, uint256 g, uint256 x, uint256 q, uint256 c) = vault.totals();
        AccountSums memory s = _auditAccounts();
        assertEq(b, s.base);
        assertEq(g, s.earned);
        assertEq(x, s.debt);
        assertEq(q, s.payables);
        assertEq(s.limits, b + g);
        assertEq(c, driver.cash());
        assertGe(c, q);
        assertEq(c + x, b + g + q + driver.donations());
        assertEq(b + g + driver.principalLost() + driver.exits(), driver.deposits() + driver.creditsAwarded());
        assertEq(driver.creditsAwarded() + q + driver.paidClaims(), driver.premiumsReceived());
    }

    function testRepaymentInOneTreeAndDefaultInAnother() public {
        driver.donate(123);
        driver.borrow(3, 99, 29);
        driver.borrow(4, 199, 59);
        driver.repay(4);
        driver.claim(1);
        driver.claim(5);
        driver.adjustEdge(1, 5, false);
        driver.defaultLoan(3);
        driver.withdraw(1, 80);
        driver.deposit(0, 17);
        assertEq(driver.principalLost(), 100);
        assertEq(driver.premiumsReceived(), 60);
        assertGt(driver.paidClaims(), 0);
        assertGt(driver.creditsAwarded(), 0);
        invariant_cashAndLimitsReconcileAfterEveryTransition();
    }
}

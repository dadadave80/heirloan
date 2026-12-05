// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProductDiamondFixture} from "./ProductDiamondFixture.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {ICreditTree} from "../../src/tree/ICreditTree.sol";
import {ILoans} from "../../src/loans/ILoans.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";

contract DepthEightDefaultTest is ProductDiamondFixture {
    address internal diamond;
    ICreditTree internal tree;
    ILoans internal loans;
    address internal admin;
    address[9] internal path;
    address internal sibling;
    uint256 internal constant PRINCIPAL = 50_000;
    uint256 internal constant INITIAL = 990_000;
    uint256 internal edge;

    function setUp() public {
        admin = makeAddr("depth admin");
        diamond = deployProduct(admin);
        tree = ICreditTree(diamond);
        loans = ILoans(diamond);
        path[0] = makeAddr("isolated fixture seed");
        vm.startPrank(admin);
        SeedVault(diamond).setSeed(path[0], true);
        tree.configureLimits(100_000, 500_000, PRINCIPAL, 1 days);
        loans.configureSchedule(8, 600_000, 300_000_000);
        loans.setPremiumTreasury(path[0]);
        vm.stopPrank();
        TOKEN.issue(path[0], INITIAL);
        vm.startPrank(path[0]);
        TOKEN.approve(diamond, INITIAL);
        SeedVault(diamond).deposit(INITIAL, path[0]);
        vm.stopPrank();
        sibling = delegate(path[0], 100, 10_000);
    }

    function buildPath(uint256 _edge) internal {
        edge = _edge;
        for (uint256 i = 1; i < path.length; ++i) path[i] = delegate(path[i - 1], 100 + i, edge);
    }

    function delegate(address _parent, uint256 _key, uint256 _amount) internal returns (address child_) {
        child_ = vm.addr(_key);
        uint64 expiry = uint64(block.timestamp + 1 hours);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Heirloan"),
                keccak256("1"),
                block.chainid,
                diamond
            )
        );
        bytes32 app = keccak256(abi.encode(_parent, child_));
        bytes32 body = keccak256(
            abi.encode(
                keccak256("Sponsorship(address sponsor,address child,bytes32 applicationId,uint64 expiry)"),
                _parent,
                child_,
                app,
                expiry
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_key, keccak256(abi.encodePacked(hex"1901", domain, body)));
        vm.prank(_parent);
        tree.sponsor(child_, _amount, app, expiry, abi.encodePacked(r, s, v));
    }

    function testIsolatedScheduledDefaultPreservesSiblingAndEnforcesFullCooldown() public {
        buildPath(60_000);
        runScheduledDefault(PRINCIPAL, true);
    }

    function testBelowThresholdDepthEightLeavesNewRiskOpen() public {
        buildPath(2);
        runScheduledDefault(1, false);
    }

    function testIndependentSeedSelfLoanCanTripAndResetAnIsolatedDeployment() public {
        buildPath(60_000);
        uint64 expiry = uint64(block.timestamp + 3600);
        vm.prank(path[0]);
        uint256 offer = loans.offer(path[0], PRINCIPAL, 120, 1, expiry, keccak256("dedicated isolated fixture"));
        loans.fundSchedule{value: 300_000_000}(offer);
        vm.mockCall(
            address(0x16b),
            abi.encodeWithSelector(IHederaScheduleService.hasScheduleCapacity.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(0x16b),
            abi.encodeWithSelector(IHederaScheduleService.scheduleCall.selector),
            abi.encode(int64(22), address(0xbbbb))
        );
        vm.prank(path[0]);
        uint256 loanId = loans.borrow(offer, 1);
        ILoans.Loan memory loan = loans.loan(loanId);
        vm.warp(loan.due + 8);
        vm.prank(loan.payer);
        loans.finalize(loanId);
        assertEq(tree.account(path[0]).base, INITIAL - PRINCIPAL);
        assertEq(tree.account(path[0]).debt, 0);
        assertEq(tree.account(path[1]).incoming, edge);
        assertTrue(tree.limits().paused);
        vm.warp(block.timestamp + 1 days);
        vm.prank(admin);
        tree.resetBreaker();
        assertFalse(tree.limits().paused);
    }

    function drawWithGasMeasurement(uint256 _offerId) internal returns (uint256 loanId_) {
        uint256 gasBefore = gasleft();
        loanId_ = loans.borrow(_offerId, 1);
        emit log_named_uint("depth-eight borrow gas (mock native schedule)", gasBefore - gasleft());
    }

    function runScheduledDefault(uint256 _loss, bool _trip) internal {
        bytes32 app = keccak256(abi.encode(path[7], path[8]));
        vm.prank(path[7]);
        uint256 offerId = loans.offer(path[8], _loss, 120, 1, uint64(block.timestamp + 1 hours), app);
        loans.fundSchedule{value: 300_000_000}(offerId);
        uint256 expiry = block.timestamp + 128;
        bytes memory capacity = abi.encodeCall(IHederaScheduleService.hasScheduleCapacity, (expiry, 600_000));
        bytes memory scheduled = abi.encodeCall(
            IHederaScheduleService.scheduleCall, (diamond, expiry, 600_000, 0, abi.encodeCall(ILoans.finalize, (1)))
        );
        vm.mockCall(address(0x16b), capacity, abi.encode(true));
        vm.mockCall(address(0x16b), scheduled, abi.encode(int64(22), address(0xaaaa)));
        vm.expectCall(address(0x16b), scheduled);
        vm.prank(path[8]);
        uint256 loanId = drawWithGasMeasurement(offerId);
        ILoans.Loan memory loan = loans.loan(loanId);
        assertEq(loan.due + 8, expiry);
        assertEq(TOKEN.balanceOf(path[8]), _loss);
        vm.warp(expiry);
        vm.prank(loan.payer);
        loans.finalize(loanId);
        assertEq(tree.limits().paused, _trip);
        assertEq(uint8(loans.loan(loanId).status), uint8(ILoans.Status.Defaulted));
        assertEq(tree.account(path[0]).base, INITIAL - _loss);
        assertEq(tree.account(path[0]).outgoing, edge - _loss + 10_000);
        assertEq(tree.account(sibling).incoming, 10_000);
        assertEq(tree.account(sibling).limit, 10_000);
        for (uint256 i = 1; i < path.length; ++i) {
            ICreditTree.Account memory node = tree.account(path[i]);
            assertEq(node.depth, i);
            assertEq(node.incoming, edge - _loss);
            assertEq(node.outgoing, i == 8 ? 0 : edge - _loss);
            assertEq(node.debt, 0);
            assertEq(node.activeLoan, 0);
        }
        (uint256 base, uint256 earned, uint256 debt, uint256 payables, uint256 liquid) = SeedVault(diamond).totals();
        assertEq(base, INITIAL - _loss);
        assertEq(earned + debt + payables, 0);
        assertEq(liquid, base);
        loans.finalize(loanId);
        assertEq(tree.account(path[0]).base, base);
        if (!_trip) return;
        vm.warp(expiry + 1 days - 1);
        vm.prank(admin);
        vm.expectRevert(ICreditTree.BreakerCooldown.selector);
        tree.resetBreaker();
        vm.warp(expiry + 1 days);
        vm.prank(admin);
        tree.resetBreaker();
        assertFalse(tree.limits().paused);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProductDiamondFixture} from "./ProductDiamondFixture.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {ILoans} from "../../src/loans/ILoans.sol";
import {ICreditTree} from "../../src/tree/ICreditTree.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";

contract SecondLevelRepaymentTest is ProductDiamondFixture {
    address private diamond;
    address private seed;
    address private sponsor;
    address private borrower;

    function setUp() public {
        address admin = makeAddr("admin");
        seed = makeAddr("seed");
        diamond = deployProduct(admin);
        sponsor = vm.addr(315);
        borrower = vm.addr(316);
        vm.startPrank(admin);
        SeedVault(diamond).setSeed(seed, true);
        ICreditTree(diamond).configureLimits(100_000, 500_000, 50_000, 86400);
        ILoans(diamond).configureSchedule(8, 600_000, 3e8);
        ILoans(diamond).setPremiumTreasury(seed);
        vm.stopPrank();
        TOKEN.issue(seed, 990_000);
        vm.startPrank(seed);
        TOKEN.approve(diamond, 990_000);
        SeedVault(diamond).deposit(990_000, seed);
        vm.stopPrank();
        bind(seed, 315, 10000, keccak256("existing seed edge"));
        bind(sponsor, 316, 1000, keccak256("in-house second-level loan"));
        vm.mockCall(
            address(0x16b),
            abi.encodeWithSelector(IHederaScheduleService.hasScheduleCapacity.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(0x16b),
            abi.encodeWithSelector(IHederaScheduleService.scheduleCall.selector),
            abi.encode(int64(22), address(0x12345))
        );
    }

    function bind(address _sponsor, uint256 _key, uint256 _units, bytes32 _app) private {
        address child = vm.addr(_key);
        uint64 expiry = uint64(block.timestamp + 86400);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Heirloan"),
                keccak256("1"),
                block.chainid,
                diamond
            )
        );
        bytes32 payload = keccak256(
            abi.encode(
                keccak256("Sponsorship(address sponsor,address child,bytes32 applicationId,uint64 expiry)"),
                _sponsor,
                child,
                _app,
                expiry
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_key, keccak256(abi.encodePacked(hex"1901", domain, payload)));
        vm.prank(_sponsor);
        ICreditTree(diamond).sponsor(child, _units, _app, expiry, abi.encodePacked(r, s, v));
    }

    function testTwoLevelRepaymentSplitsClaimsAndPreservesRootCredit() public {
        ILoans loans = ILoans(diamond);
        ICreditTree tree = ICreditTree(diamond);
        assertEq(tree.account(borrower).depth, 2);
        assertEq(tree.account(sponsor).limit, 9000);
        uint256 rootLimit = tree.account(seed).limit;
        vm.prank(sponsor);
        uint256 offerId = loans.offer(
            borrower, 1000, 7200, 100, uint64(block.timestamp + 86400), keccak256("in-house second-level loan")
        );
        vm.deal(borrower, 3e8);
        TOKEN.issue(borrower, 100);
        vm.startPrank(borrower);
        loans.fundSchedule{value: 3e8}(offerId);
        TOKEN.approve(diamond, 1100);
        uint256 loanId = loans.borrow(offerId, 100);
        assertEq(TOKEN.balanceOf(borrower), 1100);
        assertEq(loans.loan(loanId).sponsor, sponsor);
        assertEq(loans.loan(loanId).treasury, seed);
        loans.repay(loanId);
        vm.stopPrank();
        assertEq(loans.claimable(sponsor), 20);
        assertEq(loans.claimable(seed), 40);
        assertEq(loans.loan(loanId).payer.balance, 3e8);
        assertEq(uint256(loans.loan(loanId).status), uint256(ILoans.Status.Repaid));
        assertEq(tree.account(borrower).earned, 40);
        assertEq(tree.account(borrower).limit, 1040);
        assertEq(tree.account(borrower).debt, 0);
        assertEq(tree.account(seed).limit, rootLimit);
        assertEq(TOKEN.balanceOf(borrower), 0);
        assertEq(TOKEN.balanceOf(diamond), 990100);
    }
}

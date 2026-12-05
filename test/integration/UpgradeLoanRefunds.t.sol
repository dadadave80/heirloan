// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProductDiamondFixture} from "./ProductDiamondFixture.sol";
import {UpgradeLoanRefunds, RefundUpgradeGate} from "../../script/UpgradeLoanRefunds.s.sol";
import {Facet, FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {AccessControlDiamondCut} from "@lattice/governance/AccessControlDiamondCut.sol";
import {ILoans} from "../../src/loans/ILoans.sol";

contract UpgradeLoanRefundsTest is ProductDiamondFixture {
    address internal constant ADMIN = 0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd;
    address internal constant OLD = 0xa399e7d02677B771126128863658E54F6116f4A3;
    address internal product;
    bytes4[] internal selectors;
    UpgradeLoanRefunds internal migration;

    function setUp() public {
        product = deployProduct(ADMIN);
        assertEq(product, 0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19);
        IDiamondLoupe loupe = IDiamondLoupe(product);
        address original = loupe.facetAddress(ILoans.loan.selector);
        selectors = loupe.facetFunctionSelectors(original);
        vm.etch(OLD, original.code);
        FacetCut[] memory route = new FacetCut[](1);
        route[0] = FacetCut(OLD, FacetCutAction.Replace, selectors);
        vm.prank(ADMIN);
        AccessControlDiamondCut(product).diamondCut(route, address(0), "");
        migration = new UpgradeLoanRefunds();
    }

    function testUpgradeOnlyChangesApprovedSelectorsAndCannotReplay() public {
        IDiamondLoupe loupe = IDiamondLoupe(product);
        Facet[] memory beforeRoutes = loupe.facets();
        vm.prank(ADMIN);
        ILoans(product).setPremiumTreasury(ADMIN);
        (address replacement,) = migration.run();
        assertEq(loupe.facetFunctionSelectors(OLD).length, 0);
        assertEq(loupe.facetAddresses().length, beforeRoutes.length);
        for (uint256 i; i < beforeRoutes.length; ++i) {
            Facet memory f = beforeRoutes[i];
            address expected = f.facetAddress == OLD ? replacement : f.facetAddress;
            assertEq(loupe.facetFunctionSelectors(expected).length, f.functionSelectors.length);
            for (uint256 j; j < f.functionSelectors.length; ++j) {
                assertEq(loupe.facetAddress(f.functionSelectors[j]), expected);
            }
        }
        (, address treasury) = ILoans(product).scheduleConfig();
        assertEq(treasury, ADMIN);
        vm.expectRevert();
        migration.run();
    }

    function testRefusesWrongChainOrUsedCapital() public {
        vm.chainId(295);
        vm.expectRevert();
        migration.run();
        vm.chainId(296);
        TOKEN.issue(product, 1);
        vm.expectRevert();
        migration.run();
        assertEq(IDiamondLoupe(product).facetAddress(ILoans.borrow.selector), OLD);
    }

    function testGateRejectsUnexpectedFacetRuntime() public {
        RefundUpgradeGate gate = new RefundUpgradeGate();
        FacetCut[] memory wrong = new FacetCut[](1);
        wrong[0] = FacetCut(address(gate), FacetCutAction.Replace, selectors);
        vm.prank(ADMIN);
        vm.expectRevert("unexpected replacement");
        AccessControlDiamondCut(product)
            .diamondCut(new FacetCut[](0), address(gate), abi.encodeCall(gate.replaceLoans, (wrong)));
    }

    function testExecutionGateRejectsChangedHistoryEvenAfterSimulation() public {
        ILoans.Loan memory history;
        history.status = ILoans.Status.Repaid;
        vm.mockCall(product, abi.encodeCall(ILoans.loan, (1)), abi.encode(history));
        RefundUpgradeGate gate = new RefundUpgradeGate();
        FacetCut[] memory cut = new FacetCut[](1);
        cut[0] = FacetCut(address(new RefundUpgradeGate()), FacetCutAction.Replace, selectors);
        vm.prank(ADMIN);
        vm.expectRevert("existing lending history");
        AccessControlDiamondCut(product)
            .diamondCut(new FacetCut[](0), address(gate), abi.encodeCall(gate.replaceLoans, (cut)));
        assertEq(IDiamondLoupe(product).facetAddress(ILoans.borrow.selector), OLD);
    }
}

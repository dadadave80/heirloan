// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Lattice} from "@lattice/Lattice.sol";
import {AccessControlDiamondCut} from "@lattice/governance/AccessControlDiamondCut.sol";
import {FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {ICreditTree} from "../../src/tree/ICreditTree.sol";
import {ILoans} from "../../src/loans/ILoans.sol";

import {ProductDiamondFixture} from "./ProductDiamondFixture.sol";

contract UpgradeMarker {
    function version() external pure returns (uint256 version_) {
        return 2;
    }
}

contract ProductDiamondTest is ProductDiamondFixture {
    address diamond;
    address admin;
    address seed;
    uint256 constant CHILD_KEY = 222;

    function setUp() public {
        admin = makeAddr("admin");
        seed = makeAddr("seed");
        diamond = deployProduct(admin);
    }

    function testWrongChainAndUnauthorizedUpgrade() public {
        FacetCut[] memory empty = new FacetCut[](0);
        vm.expectRevert();
        AccessControlDiamondCut(diamond).diamondCut(empty, address(0), "");
        vm.expectRevert();
        Lattice(payable(diamond)).initialize(empty, address(0), "");
        assertEq(IDiamondLoupe(diamond).facetAddress(bytes4(keccak256("reset(bytes32)"))), address(0));
        assertEq(IDiamondLoupe(diamond).facetAddress(bytes4(keccak256("init()"))), address(0));
        vm.chainId(295);
        vm.expectRevert();
        deployer.run(admin);
    }

    function testAdminOnlyCutInstallsNewSelector() public {
        FacetCut[] memory cuts = new FacetCut[](1);
        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = UpgradeMarker.version.selector;
        cuts[0] = FacetCut(address(new UpgradeMarker()), FacetCutAction.Add, selectors);
        vm.expectRevert();
        vm.prank(seed);
        AccessControlDiamondCut(diamond).diamondCut(cuts, address(0), "");
        vm.prank(admin);
        AccessControlDiamondCut(diamond).diamondCut(cuts, address(0), "");
        assertEq(UpgradeMarker(diamond).version(), 2);
        assertEq(IDiamondLoupe(diamond).facetAddress(selectors[0]), cuts[0].facetAddress);
    }

    function testDepositSponsorBorrowRepayThroughDiamond() public {
        ICreditTree tree = ICreditTree(diamond);
        ILoans loans = ILoans(diamond);
        vm.startPrank(admin);
        SeedVault(diamond).setSeed(seed, true);
        tree.configureLimits(100000, 100000, 100000, 1 days);
        loans.configureSchedule(8, 900000, 3e8);
        loans.setPremiumTreasury(seed);
        vm.stopPrank();
        address child = vm.addr(CHILD_KEY);
        TOKEN.issue(seed, 100000);
        vm.startPrank(seed);
        TOKEN.approve(diamond, 100000);
        SeedVault(diamond).deposit(100000, seed);
        bytes32 app = keccak256("walking-skeleton");
        uint64 expiry = uint64(block.timestamp + 300);
        bytes memory sig = consent(child, app, expiry);
        tree.sponsor(child, 50000, app, expiry, sig);
        uint256 offerId = loans.offer(child, 10000, 60, 100, expiry, app);
        vm.stopPrank();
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
        loans.fundSchedule{value: 3e8}(offerId);
        vm.prank(child);
        uint256 id = loans.borrow(offerId, 100);
        assertEq(TOKEN.balanceOf(child), 10000);
        TOKEN.issue(child, 100);
        vm.startPrank(child);
        TOKEN.approve(diamond, 10100);
        loans.repay(id);
        vm.stopPrank();
        assertEq(uint8(loans.loan(id).status), uint8(ILoans.Status.Repaid));
        assertGt(tree.account(child).earned, 0);
        (uint256 base, uint256 earned, uint256 debt, uint256 payableAmount, uint256 cash) = SeedVault(diamond).totals();
        assertEq(debt, 0);
        assertEq(base + earned + payableAmount, cash);
        assertEq(tree.account(seed).limit + tree.account(child).limit, base + earned);
    }

    function consent(address _child, bytes32 _app, uint64 _expiry) private view returns (bytes memory sig_) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Heirloan"),
                keccak256("1"),
                block.chainid,
                diamond
            )
        );
        bytes32 contents = keccak256(
            abi.encode(
                keccak256("Sponsorship(address sponsor,address child,bytes32 applicationId,uint64 expiry)"),
                seed,
                _child,
                _app,
                _expiry
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(CHILD_KEY, keccak256(abi.encodePacked(hex"1901", domain, contents)));
        return abi.encodePacked(r, s, v);
    }
}

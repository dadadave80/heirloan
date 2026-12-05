// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {CreditLib} from "../../src/vault/CreditLib.sol";
import {CreditTreeFacet} from "../../src/tree/CreditTreeFacet.sol";
import {TreeLib} from "../../src/tree/TreeLib.sol";
import {ICreditTree} from "../../src/tree/ICreditTree.sol";

contract TreeHarness is CreditTreeFacet {
    constructor(address _seed) {
        AccessControlLib._grantRole(0, msg.sender);
        CreditLib.state().nodes[_seed].isRoot = true;
        ERC20Lib._mint(_seed, 1000);
    }

    function setDebt(address _user, uint256 _debt) external {
        CreditLib.state().nodes[_user].debt = _debt;
    }

    function loss(uint256 _amount) external {
        TreeLib.recordLoss(1, _amount);
    }
}

contract CreditTreeTest is Test {
    TreeHarness tree;
    address seed = address(1234);
    uint256 constant KEY = 123;
    bytes32 constant APP = keccak256("application");

    function setUp() public {
        tree = new TreeHarness(seed);
        tree.configureLimits(500, 600, 100, 1 hours);
    }

    function signConsent(uint256 _key, address _parent, bytes32 _application, uint64 _expiry)
        internal
        view
        returns (bytes memory sig_)
    {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Heirloan"),
                keccak256("1"),
                block.chainid,
                address(tree)
            )
        );
        bytes32 contents = keccak256(
            abi.encode(
                keccak256("Sponsorship(address sponsor,address child,bytes32 applicationId,uint64 expiry)"),
                _parent,
                vm.addr(_key),
                _application,
                _expiry
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_key, keccak256(abi.encodePacked(hex"1901", domain, contents)));
        return abi.encodePacked(r, s, v);
    }

    function add(address _parent, uint256 _key, uint256 _amount) internal returns (address child_) {
        child_ = vm.addr(_key);
        uint64 expiry = uint64(block.timestamp + 30);
        bytes memory sig = signConsent(_key, _parent, APP, expiry);
        vm.prank(_parent);
        tree.sponsor(child_, _amount, APP, expiry, sig);
    }

    function testFuzzConservationAcrossTwoLevels(uint96 _allocation, uint96 _second, uint96 _remaining) public {
        uint256 allocation = bound(_allocation, 1, 500);
        uint256 second = bound(_second, 1, allocation);
        address child = add(seed, KEY, allocation);
        address grandchild = add(child, KEY + 1, second);
        uint256 remaining = bound(_remaining, second, allocation);
        if (remaining < allocation) {
            vm.prank(seed);
            tree.revoke(child, remaining);
        }
        assertEq(tree.account(seed).limit + tree.account(child).limit + tree.account(grandchild).limit, 1000);
        assertEq(tree.account(child).incoming, remaining);
        assertEq(tree.account(grandchild).depth, 2);
    }

    function testTwentyChildrenShareOneSponsorBudget() public {
        address sponsor = add(seed, KEY, 400);
        address sibling = add(seed, KEY + 1, 100);
        uint256 seedLimit = tree.account(seed).limit;
        uint256 siblingLimit = tree.account(sibling).limit;
        uint256 childLimits;
        for (uint256 i; i < 20; ++i) {
            address child = add(sponsor, KEY + 2 + i, 20);
            childLimits += tree.account(child).limit;
            assertEq(tree.account(sponsor).limit + childLimits, 400);
            assertEq(tree.account(seed).limit, seedLimit);
            assertEq(tree.account(sibling).limit, siblingLimit);
        }
        assertEq(tree.account(sponsor).limit, 0);
        assertEq(seedLimit + siblingLimit + childLimits, 1000);
    }

    function testRevocationCannotFreeBorrowedOrDelegatedCapacity() public {
        address child = add(seed, KEY, 100);
        add(child, KEY + 1, 40);
        tree.setDebt(child, 25);
        vm.expectRevert();
        vm.prank(seed);
        tree.revoke(child, 64);
        vm.prank(seed);
        tree.revoke(child, 65);
        assertEq(tree.account(child).limit, 25);
    }

    function testConsentRejectsWrongExpiryAndApplication() public {
        uint64 expiry = uint64(block.timestamp + 10);
        bytes memory sig = signConsent(KEY, seed, APP, expiry);
        address child = vm.addr(KEY);
        vm.expectRevert();
        vm.prank(seed);
        tree.sponsor(child, 100, keccak256("other"), expiry, sig);
        vm.warp(expiry + 1);
        vm.expectRevert();
        vm.prank(seed);
        tree.sponsor(child, 100, APP, expiry, sig);
    }

    function testDailyGrossCapSurvivesRevocationAndResetsNextDay() public {
        address child = add(seed, KEY, 500);
        vm.prank(seed);
        tree.revoke(child, 0);
        vm.prank(seed);
        tree.sponsor(child, 100, bytes32(uint256(2)), 0, "");
        vm.expectRevert();
        vm.prank(seed);
        tree.sponsor(child, 1, bytes32(uint256(3)), 0, "");
        vm.warp(block.timestamp + 1 days);
        vm.prank(seed);
        tree.sponsor(child, 1, bytes32(uint256(3)), 0, "");
        assertEq(tree.account(child).incoming, 101);
    }

    function testDepthAndStablePaging() public {
        address current = seed;
        for (uint256 i = 1; i <= 8; ++i) current = add(current, KEY + i, 100);
        uint64 expiry = uint64(block.timestamp + 30);
        bytes memory sig = signConsent(KEY, current, APP, expiry);
        address child = vm.addr(KEY);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.DepthExceeded.selector, current));
        vm.prank(current);
        tree.sponsor(child, 1, APP, expiry, sig);
        (address[] memory page, uint256 next) = tree.children(seed, 0, 5);
        assertEq(page.length, 1);
        assertEq(page[0], vm.addr(KEY + 1));
        assertEq(next, 1);
        (page, next) = tree.children(seed, type(uint256).max, type(uint256).max);
        assertEq(page.length, 0);
        assertEq(next, 1);
    }

    function testSlidingLossAcrossWindowBoundaryAndRecovery() public {
        vm.warp(3599);
        tree.loss(60);
        vm.warp(3602);
        tree.loss(40);
        assertTrue(tree.limits().paused);
        tree.loss(1);
        vm.expectRevert();
        tree.resetBreaker();
        vm.warp(7202);
        tree.resetBreaker();
        assertFalse(tree.limits().paused);
        tree.loss(1);
        assertFalse(tree.limits().paused);
    }

    function testReplayRejectedAndRevokePreservesOriginalParent() public {
        address child = add(seed, KEY, 100);
        vm.prank(seed);
        tree.revoke(child, 0);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidApplication.selector, APP));
        vm.prank(seed);
        tree.sponsor(child, 100, APP, 0, "");
        address other = add(seed, KEY + 1, 100);
        uint64 expiry = uint64(block.timestamp + 10);
        bytes memory sig = signConsent(KEY, other, APP, expiry);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidSponsorship.selector, other, child));
        vm.prank(other);
        tree.sponsor(child, 1, APP, expiry, sig);
        assertEq(tree.account(child).parent, seed);
    }

    function testCumulativeEdgeCapAndPausedRisk() public {
        address child = add(seed, KEY, 400);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.EdgeCapExceeded.selector, 501, 500));
        vm.prank(seed);
        tree.sponsor(child, 101, bytes32(uint256(2)), 0, "");
        tree.loss(100);
        vm.expectRevert();
        vm.prank(seed);
        tree.sponsor(child, 1, bytes32(uint256(2)), 0, "");
        vm.prank(seed);
        tree.revoke(child, 399);
        vm.expectRevert();
        tree.configureLimits(501, 601, 101, 1 hours);
        assertEq(tree.account(child).incoming, 399);
    }

    function testReconfigurationReevaluatesHistoricalLosses() public {
        tree.loss(80);
        assertFalse(tree.limits().paused);
        tree.configureLimits(500, 600, 79, 1 hours);
        assertTrue(tree.limits().paused);
    }

    function testErc7201Slot() public pure {
        bytes32 slot =
            keccak256(abi.encode(uint256(keccak256("heirloan.storage.TreePolicy")) - 1)) & ~bytes32(uint256(0xff));
        assertEq(TreeLib.SLOT, slot);
    }

    function testCrossChainConsentAndMalformedSignatureRejected() public {
        uint64 expiry = uint64(block.timestamp + 100);
        address child = vm.addr(KEY);
        bytes memory sig = signConsent(KEY, seed, APP, expiry);
        vm.chainId(block.chainid + 1);
        vm.startPrank(seed);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidConsent.selector, child));
        tree.sponsor(child, 100, APP, expiry, sig);
        vm.expectRevert(abi.encodeWithSignature("ECDSAInvalidSignatureLength(uint256)", 1));
        tree.sponsor(child, 100, APP, expiry, hex"01");
        vm.stopPrank();
    }

    function testIncorrectSignerAndNoncanonicalSignatureRejected() public {
        uint64 expiry = uint64(block.timestamp + 100);
        address child = vm.addr(KEY);
        bytes memory wrong = signConsent(KEY + 1, seed, APP, expiry);
        vm.startPrank(seed);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidConsent.selector, child));
        tree.sponsor(child, 1, APP, expiry, wrong);
        bytes32 invalidS = bytes32(type(uint256).max);
        bytes memory malformed = abi.encodePacked(bytes32(uint256(1)), invalidS, uint8(27));
        vm.expectRevert(abi.encodeWithSignature("ECDSAInvalidSignatureS(bytes32)", invalidS));
        tree.sponsor(child, 1, APP, expiry, malformed);
        vm.stopPrank();
    }

    function testUnattachedCannotSponsorAndParentCannotBeChild() public {
        address child = vm.addr(KEY);
        vm.startPrank(child);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidSponsorship.selector, child, seed));
        tree.sponsor(seed, 1, APP, 0, "");
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidSponsorship.selector, child, address(111)));
        tree.sponsor(address(111), 1, APP, 0, "");
        vm.stopPrank();
        vm.startPrank(seed);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidSponsorship.selector, seed, seed));
        tree.sponsor(seed, 1, APP, 0, "");
        vm.stopPrank();
        add(seed, KEY, 50);
        vm.startPrank(child);
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidSponsorship.selector, child, seed));
        tree.sponsor(seed, 1, APP, 0, "");
        vm.expectRevert(abi.encodeWithSelector(ICreditTree.InvalidSponsorship.selector, child, child));
        tree.revoke(child, 0);
        vm.stopPrank();
    }

    function testLimitsAreAdminOnly() public {
        vm.expectRevert();
        vm.prank(seed);
        tree.configureLimits(1, 2, 3, 4);
        assertEq(tree.limits().edgeCap, 500);
    }
}

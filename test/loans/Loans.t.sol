// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {Loans} from "../../src/loans/Loans.sol";
import {LoanLib} from "../../src/loans/LoanLib.sol";
import {ILoans} from "../../src/loans/ILoans.sol";
import {LoanPayer} from "../../src/loans/LoanPayer.sol";
import {CreditLib} from "../../src/vault/CreditLib.sol";
import {VaultLib} from "../../src/vault/VaultLib.sol";
import {TreeLib} from "../../src/tree/TreeLib.sol";
import {ERC20} from "@lattice/tokens/ERC20/ERC20.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {IAccessControl} from "@lattice/interfaces/access/IAccessControl.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {InitializableLib} from "@lattice/utils/libraries/InitializableLib.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";
import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";

contract LoanToken is ERC20 {
    function give(address _receiver, uint256 _amount) external {
        ERC20Lib._mint(_receiver, _amount);
    }
}

contract LoanHarness is Loans {
    function bootstrap(address _asset, address _root) external {
        bytes32 slot = InitializableLib.preInitializer();
        AccessControlLib.__AccessControl_init(msg.sender);
        InitializableLib.postInitializer(slot);
        TreeLib.configure(10000, 10000, 10000, 3600);
        VaultLib.state().token = IERC20(_asset);
        CreditLib.state().nodes[_root].isRoot = true;
        ERC20Lib._mint(_root, 10000);
    }

    function edge(address _p, address _c, uint256 _amount) external {
        CreditLib.Node storage n = CreditLib.state().nodes[_c];
        n.parent = _p;
        n.depth = CreditLib.state().nodes[_p].depth + 1;
        n.incoming = _amount;
        CreditLib.state().nodes[_p].outgoing += _amount;
    }

    function receipt(uint256 _id) external view returns (bytes32 hash_) {
        return LoanLib.state().terminalReceipts[_id];
    }

    function useLegacyPayer(uint256 _id, address _payer) external {
        LoanLib.state().loans[_id].payer = _payer;
    }

    function edgeState(address _who) external view returns (uint256 incoming_, uint256 outgoing_) {
        CreditLib.Node storage n = CreditLib.state().nodes[_who];
        return (n.incoming, n.outgoing);
    }

    function addEarned(address _a, uint256 _amount) external {
        CreditLib.state().nodes[_a].earned += _amount;
        CreditLib.state().earned += _amount;
    }

    function ledger(address _a)
        external
        view
        returns (uint256 free_, uint256 earned_, uint256 shares_, uint256 outstanding_, uint256 payable_)
    {
        return (
            CreditLib.freeCapacity(_a),
            CreditLib.state().nodes[_a].earned,
            ERC20Lib.balanceOf(_a),
            CreditLib.state().outstanding,
            VaultLib.state().totalPayable
        );
    }
}

/// Matches the two methods implemented by every product-v1 native payer.
contract LegacyReceiptPayer {
    address private immutable diamond;
    bool public released;

    constructor(address _diamond, bool _released) {
        diamond = _diamond;
        released = _released;
    }

    function release() external {
        require(msg.sender == diamond && !released);
        released = true;
    }
}

contract LoansTest is Test {
    LoanHarness internal h;
    LoanToken internal token;
    address internal constant ROOT = address(0xAA);
    address internal constant SPONSOR = address(0xBB);
    address internal constant USER = address(0xCC);
    address internal constant TREASURY = address(0xDD);
    address internal constant HSS = address(0x16b);
    uint256 internal constant RESERVE = 3e8;

    function setUp() public {
        vm.chainId(296);
        token = new LoanToken();
        h = new LoanHarness();
        h.bootstrap(address(token), ROOT);
        token.give(address(h), 10000);
        h.edge(ROOT, SPONSOR, 8000);
        h.edge(SPONSOR, USER, 5000);
        h.configureSchedule(8, 600000, RESERVE);
        h.setPremiumTreasury(TREASURY);
        vm.mockCall(HSS, abi.encodeWithSelector(IHederaScheduleService.hasScheduleCapacity.selector), abi.encode(true));
        vm.mockCall(
            HSS,
            abi.encodeWithSelector(IHederaScheduleService.scheduleCall.selector),
            abi.encode(int64(22), address(0xABC))
        );
    }

    function makeOffer(address _from, address _to, uint256 _p, uint256 _fee, bytes32 _app)
        private
        returns (uint256 id_)
    {
        vm.prank(_from);
        id_ = h.offer(_to, _p, 60, _fee, uint64(block.timestamp + 100), _app);
        h.fundSchedule{value: RESERVE}(id_);
    }

    function take(uint256 _id, address _who) private returns (uint256 id_) {
        vm.prank(_who);
        id_ = h.borrow(_id, type(uint256).max);
    }

    function testFuzzRepaymentConservesCashAndNeverTouchesNextLoan(uint96 _raw) public {
        uint256 fee = bound(_raw, 1, 500);
        uint256 id = take(makeOffer(SPONSOR, USER, 1000, fee, "a"), USER);
        ILoans.Loan memory l = h.loan(id);
        assertEq(l.payer.balance, RESERVE);
        assertEq(l.schedule, address(0xABC));
        token.give(USER, fee);
        vm.startPrank(USER);
        token.approve(address(h), type(uint256).max);
        h.repay(id);
        h.repay(id);
        vm.stopPrank();
        uint256 sponsorFee = fee / 5;
        uint256 earned = (fee - sponsorFee) / 2;
        assertEq(h.claimable(SPONSOR), sponsorFee);
        assertEq(h.claimable(TREASURY), fee - sponsorFee - earned);
        (, uint256 credited,, uint256 outstanding, uint256 owed) = h.ledger(USER);
        assertEq(credited, earned);
        assertEq(token.balanceOf(address(h)), 10000 + fee);
        assertEq(token.balanceOf(USER), 0);
        assertEq(outstanding, 0);
        assertEq(owed, fee - earned);
        vm.prank(SPONSOR);
        assertEq(h.claim(SPONSOR), sponsorFee);
        uint256 next = take(makeOffer(SPONSOR, USER, 100, 5, "b"), USER);
        vm.warp(l.due);
        h.finalize(id);
        assertEq(uint8(h.loan(next).status), uint8(ILoans.Status.Active));
    }

    function testFuzzDefaultBurnsOnlyThisPath(uint96 _amount) public {
        uint256 p = bound(_amount, 10, 5000);
        h.addEarned(USER, 3);
        h.addEarned(SPONSOR, 6);
        h.addEarned(ROOT, 1);
        token.give(address(h), 10);
        uint256 id = take(makeOffer(SPONSOR, USER, p, 20, "a"), USER);
        vm.expectRevert();
        h.finalize(id);
        vm.warp(h.loan(id).due);
        vm.prank(USER);
        vm.expectRevert();
        h.repay(id);
        h.finalize(id);
        h.finalize(id);
        (uint256 free,,, uint256 outstanding,) = h.ledger(USER);
        assertEq(free, 5003 - p);
        assertEq(outstanding, 0);
        (uint256 sponsorFree,,,,) = h.ledger(SPONSOR);
        assertEq(sponsorFree, 3006);
        (uint256 rootFree,, uint256 shares,,) = h.ledger(ROOT);
        assertEq(rootFree, 2001);
        assertEq(shares, 10000 - p + 10);
    }

    function testScheduleReservesAreIsolatedAndOnlyFunderChoosesRefundReceiver() public {
        vm.prank(SPONSOR);
        uint256 id = h.offer(USER, 100, 5, 5, uint64(block.timestamp + 120), "budget");
        vm.expectRevert(ILoans.InvalidFunding.selector);
        h.fundSchedule{value: RESERVE - 1}(id);
        vm.prank(USER);
        vm.expectRevert();
        h.borrow(id, 5);
        uint256 other = makeOffer(SPONSOR, USER, 100, 20, "other");
        h.fundSchedule{value: RESERVE}(id);
        h.configureSchedule(9, 999999, RESERVE + 1);
        ILoans.Offer memory o = h.offerTerms(id);
        assertEq(o.config.reserve, RESERVE);
        assertEq(o.config.margin, 8);
        vm.prank(SPONSOR);
        vm.expectRevert();
        h.refundUnusedFunding(id, payable(SPONSOR));
        vm.expectRevert();
        h.refundUnusedFunding(id, payable(ROOT));
        vm.expectRevert();
        h.fundSchedule{value: RESERVE}(id);
        uint256 loanId = take(other, USER);
        assertEq(h.loan(loanId).payer.balance, RESERVE);
        assertEq(address(h).balance, RESERVE);
        vm.warp(o.expiresAt);
        vm.prank(USER);
        vm.expectRevert();
        h.borrow(id, 5);
        uint256 beforeBalance = ROOT.balance;
        h.refundUnusedFunding(id, payable(ROOT));
        assertEq(ROOT.balance, beforeBalance + RESERVE);
        assertEq(address(h).balance, 0);
        vm.expectRevert();
        h.refundUnusedFunding(id, payable(ROOT));
    }

    function testBookingFailureRollsBackDebtOfferAndEscrow() public {
        uint256 id = makeOffer(SPONSOR, USER, 100, 5, "retry");
        vm.mockCall(HSS, abi.encodeWithSelector(IHederaScheduleService.hasScheduleCapacity.selector), abi.encode(false));
        vm.prank(USER);
        vm.expectRevert(LoanPayer.NoCapacity.selector);
        h.borrow(id, 5);
        assertEq(h.offerTerms(id).loanId, 0);
        assertEq(address(h).balance, RESERVE);
        assertEq(token.balanceOf(USER), 0);
        vm.mockCall(HSS, abi.encodeWithSelector(IHederaScheduleService.hasScheduleCapacity.selector), abi.encode(true));
        vm.mockCall(
            HSS, abi.encodeWithSelector(IHederaScheduleService.scheduleCall.selector), abi.encode(int64(1), address(0))
        );
        vm.prank(USER);
        vm.expectRevert(abi.encodeWithSelector(LoanPayer.BookingFailed.selector, int64(1)));
        h.borrow(id, 5);
        vm.mockCall(
            HSS,
            abi.encodeWithSelector(IHederaScheduleService.scheduleCall.selector),
            abi.encode(int64(22), address(0xABC))
        );
        assertEq(take(id, USER), 1);
        assertEq(token.balanceOf(USER), 100);
    }

    function testAdminTermsAndTerminalRefund() public {
        vm.startPrank(USER);
        vm.expectRevert();
        h.configureSchedule(8, 200000, 1);
        vm.expectRevert();
        h.setPremiumTreasury(USER);
        vm.expectRevert();
        h.confirmTerminalReceipt(1, bytes32(uint256(1)));
        vm.stopPrank();
        vm.expectRevert();
        h.configureSchedule(7, 200000, 1);
        vm.expectRevert();
        h.configureSchedule(8, 0, 1);
        vm.expectRevert();
        h.configureSchedule(8, 15000001, 1);
        vm.expectRevert();
        h.configureSchedule(8, 200000, 0);
        vm.expectRevert();
        h.setPremiumTreasury(address(0));
        vm.expectRevert();
        h.setPremiumTreasury(address(h));
        (ILoans.ScheduleConfig memory c, address treasury) = h.scheduleConfig();
        assertEq(c.margin, 8);
        assertEq(c.gasLimit, 600000);
        assertEq(c.reserve, RESERVE);
        assertEq(treasury, TREASURY);
        uint256 id = take(makeOffer(ROOT, ROOT, 100, 10, "self"), ROOT);
        ILoans.Loan memory l = h.loan(id);
        LoanPayer payer = LoanPayer(l.payer);
        vm.expectRevert();
        payer.book(id, 100000);
        vm.expectRevert();
        payer.release();
        vm.expectRevert();
        payer.withdrawRefund(payable(ROOT));
        vm.expectRevert();
        h.confirmTerminalReceipt(id, bytes32(uint256(1)));
        vm.warp(l.due);
        h.finalize(id);
        (,, uint256 shares,,) = h.ledger(ROOT);
        assertEq(shares, 9900);
        assertEq(l.delegationPremium, 0);
        vm.expectRevert();
        h.confirmTerminalReceipt(id, bytes32(uint256(1)));
        vm.warp(payer.expiry() + 1);
        vm.expectRevert();
        h.confirmTerminalReceipt(id, bytes32(0));
        h.confirmTerminalReceipt(id, bytes32(uint256(1)));
        vm.prank(ROOT);
        vm.expectRevert();
        payer.withdrawRefund(payable(ROOT));
        vm.expectRevert();
        payer.withdrawRefund(payable(address(0)));
        payer.withdrawRefund(payable(ROOT));
        payer.withdrawRefund(payable(ROOT));
        assertEq(ROOT.balance, RESERVE);
        h.confirmTerminalReceipt(id, bytes32(uint256(1)));
        assertEq(h.receipt(id), bytes32(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(ILoans.ReceiptConflict.selector, id, bytes32(uint256(1))));
        h.confirmTerminalReceipt(id, bytes32(uint256(2)));
    }

    function testOfferPermissionsReplayAndTransferFailure() public {
        vm.prank(USER);
        vm.expectRevert();
        h.offer(USER, 1, 60, 1, uint64(block.timestamp + 10), "a");
        vm.prank(SPONSOR);
        vm.expectRevert();
        h.offer(USER, 5001, 60, 1, uint64(block.timestamp + 10), "a");
        vm.prank(SPONSOR);
        vm.expectRevert();
        h.offer(USER, 1, 0, 1, uint64(block.timestamp + 10), "a");
        uint256 id = makeOffer(SPONSOR, USER, 100, 7, "a");
        vm.prank(SPONSOR);
        vm.expectRevert();
        h.offer(USER, 100, 60, 1, uint64(block.timestamp + 10), "a");
        vm.prank(SPONSOR);
        vm.expectRevert();
        h.borrow(id, 7);
        vm.prank(USER);
        vm.expectRevert();
        h.borrow(id, 6);
        h.setPremiumTreasury(address(0x1234));
        uint256 live = take(id, USER);
        assertEq(h.loan(live).treasury, TREASURY);
        vm.prank(USER);
        vm.expectRevert();
        h.borrow(id, 7);
        vm.prank(USER);
        vm.expectRevert();
        h.repay(live);
        assertEq(uint8(h.loan(live).status), uint8(ILoans.Status.Active));
        vm.prank(SPONSOR);
        vm.expectRevert();
        h.repay(live);
        vm.expectRevert();
        h.repay(0);
        vm.expectRevert();
        h.finalize(0);
        vm.expectRevert();
        h.claim(address(0));
        assertEq(h.claim(ROOT), 0);
    }

    function testOwnEarnedAbsorbsEntireLossWithActiveDescendants() public {
        h.addEarned(USER, 20);
        token.give(address(h), 20);
        h.edge(USER, address(0xEE), 2000);
        uint256 junior = take(makeOffer(USER, address(0xEE), 110, 5, "descendant"), address(0xEE));
        uint256 id = take(makeOffer(SPONSOR, USER, 20, 5, "buffer"), USER);
        vm.warp(h.loan(id).due);
        h.finalize(id);
        (uint256 free, uint256 earned,,,) = h.ledger(USER);
        assertEq(free, 3000);
        assertEq(earned, 0);
        (free,,,,) = h.ledger(address(0xEE));
        assertEq(free, 1890);
        assertEq(uint8(h.loan(junior).status), uint8(ILoans.Status.Active));
        (free,,,,) = h.ledger(SPONSOR);
        assertEq(free, 3000);
    }

    function testDepthEightScheduleBooksExactCallbackAndFinalizesEveryAffectedEdge() public {
        address parent = USER;
        address leaf;
        for (uint160 i = 3; i <= 8; ++i) {
            leaf = address(0x1000 + i);
            h.edge(parent, leaf, 4000);
            if (i != 8) parent = leaf;
        }
        uint256 id = makeOffer(parent, leaf, 3000, 100, "deep");
        uint256 expectedExpiry = block.timestamp + 68;
        vm.expectCall(HSS, abi.encodeCall(IHederaScheduleService.hasScheduleCapacity, (expectedExpiry, 600000)));
        vm.expectCall(
            HSS,
            abi.encodeCall(
                IHederaScheduleService.scheduleCall,
                (address(h), expectedExpiry, 600000, 0, abi.encodeCall(ILoans.finalize, (uint256(1))))
            )
        );
        uint256 live = take(id, leaf);
        vm.warp(h.loan(live).due);
        h.finalize(live);
        (uint256 incoming, uint256 outgoing) = h.edgeState(ROOT);
        assertEq(incoming, 0);
        assertEq(outgoing, 5000);
        (incoming, outgoing) = h.edgeState(SPONSOR);
        assertEq(incoming, 5000);
        assertEq(outgoing, 2000);
        (incoming, outgoing) = h.edgeState(USER);
        assertEq(incoming, 2000);
        assertEq(outgoing, 1000);
        for (uint160 i = 3; i <= 8; ++i) {
            (incoming, outgoing) = h.edgeState(address(0x1000 + i));
            assertEq(incoming, 1000);
            assertEq(outgoing, i == 8 ? 0 : 1000);
        }
        (uint256 leafFree,,,,) = h.ledger(leaf);
        assertEq(leafFree, 1000);
        (uint256 rootFree,, uint256 shares,,) = h.ledger(ROOT);
        assertEq(shares, 7000);
        assertEq(rootFree, 2000);
    }

    function testRootRepaysBeforeBoundaryAndCanConfirmNativeReceipt() public {
        uint256 live = take(makeOffer(ROOT, ROOT, 100, 7, "root"), ROOT);
        ILoans.Loan memory l = h.loan(live);
        vm.warp(l.due - 1);
        token.give(ROOT, 7);
        vm.startPrank(ROOT);
        token.approve(address(h), 107);
        h.repay(live);
        vm.stopPrank();
        assertEq(l.protocolPremium, 7);
        assertEq(l.delegationPremium, 0);
        (, uint256 earned,, uint256 outstanding, uint256 owed) = h.ledger(ROOT);
        assertEq(earned, 3);
        assertEq(owed, 4);
        assertEq(outstanding, 0);
        assertEq(h.claimable(ROOT), 0);
        assertEq(h.claimable(TREASURY), 4);
        vm.warp(LoanPayer(l.payer).expiry() + 1);
        h.confirmTerminalReceipt(live, bytes32("nativeReceipt"));
        assertEq(h.receipt(live), bytes32("nativeReceipt"));
    }

    function testInvalidOfferBoundsAndUnconfiguredQuotes() public {
        uint64 expiry = uint64(block.timestamp + 10);
        vm.startPrank(SPONSOR);
        vm.expectRevert(ILoans.InvalidTerms.selector);
        h.offer(USER, 1, 10, type(uint256).max, expiry, "overflow");
        vm.expectRevert(ILoans.InvalidTerms.selector);
        h.offer(USER, 1, 10, 3, uint64(block.timestamp), "expired");
        vm.expectRevert(ILoans.InvalidTerms.selector);
        h.offer(USER, 1, 10, 3, expiry, 0);
        vm.stopPrank();
        LoanHarness fresh = new LoanHarness();
        fresh.bootstrap(address(token), ROOT);
        vm.prank(ROOT);
        vm.expectRevert(ILoans.InvalidTerms.selector);
        fresh.offer(ROOT, 10, 10, 3, expiry, "unconfigured");
        fresh.configureSchedule(8, 600000, RESERVE);
        vm.prank(ROOT);
        vm.expectRevert(ILoans.InvalidTerms.selector);
        fresh.offer(ROOT, 10, 10, 3, expiry, "treasury");
    }

    function testTerminalConfirmationUnderstandsExistingPayersAcrossUpgrade() public {
        uint256 first = take(makeOffer(SPONSOR, USER, 100, 8, "legacy"), USER);
        uint256 second = take(makeOffer(ROOT, ROOT, 10, 1, "legacy-released"), ROOT);
        vm.warp(h.loan(second).due + 10);
        h.finalize(first);
        h.finalize(second);
        LegacyReceiptPayer unreleased = new LegacyReceiptPayer(address(h), false);
        LegacyReceiptPayer previouslyReleased = new LegacyReceiptPayer(address(h), true);
        h.useLegacyPayer(first, address(unreleased));
        h.useLegacyPayer(second, address(previouslyReleased));
        h.confirmTerminalReceipt(first, bytes32("first"));
        h.confirmTerminalReceipt(first, bytes32("first"));
        assertTrue(unreleased.released());
        assertEq(h.receipt(first), bytes32("first"));
        // The historical confirmation event remains authoritative for an already released v1 payer.
        h.confirmTerminalReceipt(second, bytes32("old"));
        assertTrue(previouslyReleased.released());
        assertEq(h.receipt(second), bytes32(0));
    }

    function testConcurrentFundedOffersCannotReplaceOneActiveLoanOrRefundConsumedFunding() public {
        uint256 a = makeOffer(SPONSOR, USER, 500, 10, "one");
        uint256 b = makeOffer(SPONSOR, USER, 300, 7, "two");
        uint256 active = take(a, USER);
        vm.prank(USER);
        vm.expectRevert(ILoans.InsufficientCapacity.selector);
        h.borrow(b, 7);
        assertEq(h.loan(active).principal, 500);
        vm.warp(h.offerTerms(a).expiresAt);
        vm.expectRevert(ILoans.InvalidFunding.selector);
        h.refundUnusedFunding(a, payable(ROOT));
        h.refundUnusedFunding(b, payable(ROOT));
        assertEq(ROOT.balance, RESERVE);
    }

    function testRefundAuthorityEventsAndFailedReceiverAtEligibleTimes() public {
        uint256 id = take(makeOffer(SPONSOR, USER, 100, 9, "closed"), USER);
        uint256 unused = makeOffer(SPONSOR, USER, 200, 9, "unused");
        LoanPayer payer = LoanPayer(h.loan(id).payer);
        bytes32 receipt = keccak256("terminal");
        vm.warp(payer.expiry());
        h.finalize(id);
        vm.expectRevert(LoanPayer.RefundUnavailable.selector);
        h.confirmTerminalReceipt(id, receipt);
        vm.warp(h.offerTerms(unused).expiresAt);
        vm.prank(USER);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, USER, bytes32(0))
        );
        h.confirmTerminalReceipt(id, receipt);
        vm.expectRevert(LoanPayer.RefundUnavailable.selector);
        payer.release();
        vm.expectEmit(true, true, true, true, address(h));
        emit ILoans.TerminalReceiptConfirmed(id, address(payer), receipt);
        h.confirmTerminalReceipt(id, receipt);
        vm.recordLogs();
        h.confirmTerminalReceipt(id, receipt);
        assertEq(vm.getRecordedLogs().length, 0);
        vm.prank(USER);
        vm.expectRevert(ILoans.InvalidFunding.selector);
        h.refundUnusedFunding(unused, payable(USER));
        vm.expectRevert(ILoans.NativeTransferFailed.selector);
        h.refundUnusedFunding(unused, payable(address(token)));
        assertEq(h.offerTerms(unused).funder, address(this));
        vm.expectEmit(true, true, true, true, address(h));
        emit ILoans.UnusedFundingReturned(unused, address(this), ROOT, RESERVE);
        h.refundUnusedFunding(unused, payable(ROOT));
        vm.expectRevert(ILoans.NativeTransferFailed.selector);
        payer.withdrawRefund(payable(address(token)));
        assertEq(address(payer).balance, RESERVE);
        vm.expectEmit(true, true, false, true, address(payer));
        emit LoanPayer.RefundWithdrawn(address(this), ROOT, RESERVE);
        payer.withdrawRefund(payable(ROOT));
        assertEq(ROOT.balance, 2 * RESERVE);
    }
}

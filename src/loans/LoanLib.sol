// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CreditLib} from "../vault/CreditLib.sol";
import {VaultLib} from "../vault/VaultLib.sol";
import {TreeLib} from "../tree/TreeLib.sol";
import {ILoans} from "./ILoans.sol";
import {LoanPayer} from "./LoanPayer.sol";

library LoanLib {
    /// @custom:storage-location erc7201:heirloan.storage.Loans
    struct State {
        ILoans.ScheduleConfig config;
        address treasury;
        uint256 nextOffer;
        uint256 nextLoan;
        mapping(uint256 => ILoans.Offer) offers;
        mapping(uint256 => ILoans.Loan) loans;
        mapping(address => mapping(bytes32 => bool)) applications;
        mapping(uint256 => bytes32) terminalReceipts;
    }

    function state() internal pure returns (State storage s_) {
        bytes32 slot = keccak256(abi.encode(uint256(keccak256("heirloan.storage.Loans")) - 1)) & ~bytes32(uint256(255));
        assembly ("memory-safe") { s_.slot := slot }
    }

    function offer(
        address _borrower,
        uint256 _principal,
        uint64 _term,
        uint256 _interest,
        uint64 _expiresAt,
        bytes32 _app
    ) internal returns (uint256 offerId_) {
        TreeLib.requireRiskOpen();
        State storage s = state();
        CreditLib.Node storage node = CreditLib.state().nodes[_borrower];
        if (_borrower == address(0) || (node.isRoot ? msg.sender != _borrower : node.parent != msg.sender)) {
            revert ILoans.InvalidAccount();
        }
        if (
            _principal == 0 || _term == 0 || _interest == 0 || _interest > type(uint256).max - _principal
                || _expiresAt <= block.timestamp || _app == 0 || s.config.reserve == 0 || s.treasury == address(0)
        ) revert ILoans.InvalidTerms();
        if (s.applications[_borrower][_app]) revert ILoans.DuplicateApplication();
        if (_principal > CreditLib.freeCapacity(_borrower)) revert ILoans.InsufficientCapacity();
        s.applications[_borrower][_app] = true;
        offerId_ = ++s.nextOffer;
        ILoans.Offer storage o = s.offers[offerId_];
        o.borrower = _borrower;
        o.sponsor = msg.sender;
        o.treasury = s.treasury;
        o.applicationId = _app;
        o.principal = _principal;
        o.interest = _interest;
        o.term = _term;
        o.expiresAt = _expiresAt;
        o.config = s.config;
        emit ILoans.Offered(offerId_, _borrower, msg.sender, _app, _principal, _term, _interest, _expiresAt);
    }

    function borrow(uint256 _offerId, uint256 _maxTotalPremium) internal returns (uint256 loanId_) {
        TreeLib.requireRiskOpen();
        State storage s = state();
        ILoans.Offer storage o = s.offers[_offerId];
        if (msg.sender != o.borrower) revert ILoans.UnauthorizedBorrower();
        if (block.timestamp >= o.expiresAt || o.loanId != 0 || o.funder == address(0) || o.interest > _maxTotalPremium)
        {
            revert ILoans.OfferUnavailable(_offerId);
        }
        CreditLib.State storage credit = CreditLib.state();
        CreditLib.Node storage node = credit.nodes[msg.sender];
        if (node.activeLoan != 0 || o.principal > CreditLib.freeCapacity(msg.sender) || o.principal > VaultLib.liquid())
        {
            revert ILoans.InsufficientCapacity();
        }
        loanId_ = ++s.nextLoan;
        o.loanId = loanId_;
        ILoans.Loan storage l = s.loans[loanId_];
        l.borrower = msg.sender;
        l.sponsor = o.sponsor;
        l.treasury = o.treasury;
        l.principal = o.principal;
        l.delegationPremium = node.isRoot ? 0 : o.interest / 5;
        l.protocolPremium = o.interest - l.delegationPremium;
        l.due = block.timestamp + o.term;
        l.status = ILoans.Status.Active;
        node.activeLoan = loanId_;
        node.debt = o.principal;
        credit.outstanding += o.principal;
        uint256 expiry = l.due + o.config.margin;
        LoanPayer payer = new LoanPayer{value: o.config.reserve}(o.funder, expiry);
        l.payer = address(payer);
        l.schedule = payer.book(loanId_, o.config.gasLimit);
        VaultLib.pay(msg.sender, o.principal);
        emit ILoans.Borrowed(loanId_, msg.sender, _offerId, l.principal, l.due, l.protocolPremium, l.delegationPremium);
        emit ILoans.Scheduled(loanId_, l.payer, l.schedule, expiry, o.config.gasLimit, o.config.reserve);
    }

    function accrue(uint256 _id, address _recipient, uint256 _amount) private {
        if (_amount == 0) return;
        VaultLib.State storage v = VaultLib.state();
        v.claims[_recipient] += _amount;
        v.totalPayable += _amount;
        emit ILoans.PremiumAccrued(_id, _recipient, _amount);
    }

    function close(ILoans.Loan storage _l, uint256 _id, ILoans.Status _status) private {
        CreditLib.State storage credit = CreditLib.state();
        CreditLib.Node storage node = credit.nodes[_l.borrower];
        if (node.activeLoan != _id || node.debt != _l.principal) revert ILoans.InvalidLoan(_id);
        _l.status = _status;
        node.debt = 0;
        node.activeLoan = 0;
        credit.outstanding -= _l.principal;
    }

    function repay(uint256 _id) internal {
        ILoans.Loan storage l = state().loans[_id];
        if (l.status == ILoans.Status.None) revert ILoans.InvalidLoan(_id);
        if (msg.sender != l.borrower) revert ILoans.UnauthorizedBorrower();
        if (l.status == ILoans.Status.Repaid) return;
        if (l.status != ILoans.Status.Active || block.timestamp >= l.due) revert ILoans.InvalidLoanTime(_id);
        close(l, _id, ILoans.Status.Repaid);
        VaultLib.pull(msg.sender, l.principal + l.protocolPremium + l.delegationPremium);
        uint256 earned = l.protocolPremium / 2;
        CreditLib.state().earned += earned;
        CreditLib.state().nodes[msg.sender].earned += earned;
        accrue(_id, l.treasury, l.protocolPremium - earned);
        accrue(_id, l.sponsor, l.delegationPremium);
        emit ILoans.Repaid(_id, l.borrower, l.principal, l.protocolPremium, l.delegationPremium, earned);
    }

    function finalize(uint256 _id) internal {
        ILoans.Loan storage l = state().loans[_id];
        if (l.status == ILoans.Status.None) revert ILoans.InvalidLoan(_id);
        if (l.status != ILoans.Status.Active) return;
        if (block.timestamp < l.due) revert ILoans.InvalidLoanTime(_id);
        close(l, _id, ILoans.Status.Defaulted);
        uint256 loss = l.principal;
        address account = l.borrower;
        address child;
        while (loss > 0) {
            CreditLib.Node storage node = CreditLib.state().nodes[account];
            uint256 edgeCut = child == address(0) ? 0 : loss;
            node.outgoing -= edgeCut;
            uint256 burned = node.earned < loss ? node.earned : loss;
            node.earned -= burned;
            CreditLib.state().earned -= burned;
            loss -= burned;
            uint256 baseLoss = node.isRoot ? loss : 0;
            emit ILoans.LossApplied(_id, account, child, edgeCut, burned, baseLoss);
            if (node.isRoot) {
                if (baseLoss != 0) VaultLib.burnSeedLoss(account, baseLoss);
                break;
            }
            node.incoming -= loss;
            child = account;
            account = node.parent;
        }
        TreeLib.recordLoss(_id, l.principal);
        emit ILoans.Defaulted(_id, l.borrower, l.principal);
    }
}

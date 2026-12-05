// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccessControlLib, DEFAULT_ADMIN_ROLE} from "@lattice/access/libraries/AccessControlLib.sol";
import {ReentrancyGuard} from "@lattice/security/ReentrancyGuard.sol";
import {VaultLib} from "../vault/VaultLib.sol";
import {ILoans} from "./ILoans.sol";
import {LoanLib} from "./LoanLib.sol";
import {LoanPayer} from "./LoanPayer.sol";

contract Loans is ILoans, ReentrancyGuard {
    function configureSchedule(uint64 _margin, uint256 _gasLimit, uint256 _reserve) external {
        AccessControlLib.checkRole(DEFAULT_ADMIN_ROLE);
        if (_margin < 8 || _gasLimit == 0 || _gasLimit > 15_000_000 || _reserve == 0) revert InvalidTerms();
        LoanLib.state().config = ScheduleConfig(_margin, _gasLimit, _reserve);
        emit ScheduleConfigured(_margin, _gasLimit, _reserve);
    }

    function setPremiumTreasury(address _treasury) external {
        AccessControlLib.checkRole(DEFAULT_ADMIN_ROLE);
        if (_treasury == address(0) || _treasury == address(this)) revert InvalidAccount();
        LoanLib.state().treasury = _treasury;
        emit PremiumTreasurySet(_treasury);
    }

    function scheduleConfig() external view returns (ScheduleConfig memory config_, address treasury_) {
        return (LoanLib.state().config, LoanLib.state().treasury);
    }

    function offer(
        address _borrower,
        uint256 _principal,
        uint64 _term,
        uint256 _interest,
        uint64 _expiresAt,
        bytes32 _applicationId
    ) external returns (uint256 offerId_) {
        return LoanLib.offer(_borrower, _principal, _term, _interest, _expiresAt, _applicationId);
    }

    function offerTerms(uint256 _offerId) external view returns (Offer memory terms_) {
        return LoanLib.state().offers[_offerId];
    }

    function fundSchedule(uint256 _offerId) external payable {
        Offer storage o = LoanLib.state().offers[_offerId];
        if (
            o.funder != address(0) || msg.value != o.config.reserve || o.borrower == address(0)
                || block.timestamp >= o.expiresAt
        ) revert InvalidFunding();
        o.funder = msg.sender;
        emit ScheduleFunded(_offerId, msg.sender, msg.value);
    }

    function refundUnusedFunding(uint256 _offerId, address payable _receiver) external nonReentrant {
        Offer storage o = LoanLib.state().offers[_offerId];
        if (msg.sender != o.funder || _receiver == address(0) || block.timestamp < o.expiresAt || o.loanId != 0) {
            revert InvalidFunding();
        }
        o.funder = address(0);
        (bool ok,) = _receiver.call{value: o.config.reserve}("");
        if (!ok) revert NativeTransferFailed();
        emit UnusedFundingReturned(_offerId, msg.sender, _receiver, o.config.reserve);
    }

    function borrow(uint256 _offerId, uint256 _maxTotalPremium) external nonReentrant returns (uint256 loanId_) {
        return LoanLib.borrow(_offerId, _maxTotalPremium);
    }

    function loan(uint256 _loanId) external view returns (Loan memory loan_) {
        return LoanLib.state().loans[_loanId];
    }

    function repay(uint256 _loanId) external nonReentrant {
        LoanLib.repay(_loanId);
    }

    function finalize(uint256 _loanId) external nonReentrant {
        LoanLib.finalize(_loanId);
    }

    function claim(address _receiver) external nonReentrant returns (uint256 amount_) {
        if (_receiver == address(0) || _receiver == address(this)) revert InvalidAccount();
        VaultLib.State storage v = VaultLib.state();
        amount_ = v.claims[msg.sender];
        if (amount_ == 0) return 0;
        v.claims[msg.sender] = 0;
        v.totalPayable -= amount_;
        VaultLib.pay(_receiver, amount_);
        emit Claimed(msg.sender, _receiver, amount_);
    }

    function claimable(address _recipient) external view returns (uint256 amount_) {
        return VaultLib.state().claims[_recipient];
    }

    /// Admin attests the native schedule's terminal Mirror receipt before the original funder can recover surplus.
    function confirmTerminalReceipt(uint256 _loanId, bytes32 _nativeReceiptHash) external {
        AccessControlLib.checkRole(DEFAULT_ADMIN_ROLE);
        Loan storage l = LoanLib.state().loans[_loanId];
        if (_nativeReceiptHash == 0 || (l.status != Status.Repaid && l.status != Status.Defaulted)) {
            revert InvalidLoan(_loanId);
        }
        LoanLib.State storage state = LoanLib.state();
        bytes32 prior = state.terminalReceipts[_loanId];
        if (prior == _nativeReceiptHash) return;
        if (prior != 0) revert ReceiptConflict(_loanId, prior);
        LoanPayer payer = LoanPayer(l.payer);
        // The confirmation event already records the authoritative digest for previously released v1 payers.
        if (payer.released()) return;
        payer.release();
        state.terminalReceipts[_loanId] = _nativeReceiptHash;
        emit TerminalReceiptConfirmed(_loanId, l.payer, _nativeReceiptHash);
    }
}

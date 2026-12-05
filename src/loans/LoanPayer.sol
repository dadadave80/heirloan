// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";
import {HederaResponseCodes} from "@lattice/interfaces/external/hedera/HederaResponseCodes.sol";
import {ILoans} from "./ILoans.sol";

/// A distinct native account per schedule keeps its execution reserve isolated.
contract LoanPayer {
    address public immutable diamond;
    address public immutable funder;
    uint256 public immutable expiry;
    bool public released;
    bool private booked;
    event RefundWithdrawn(address indexed funder, address indexed receiver, uint256 amount);
    error Unauthorized();
    error NoCapacity();
    error BookingFailed(int64 code);
    error RefundUnavailable();

    constructor(address _funder, uint256 _expiry) payable {
        diamond = msg.sender;
        funder = _funder;
        expiry = _expiry;
    }

    function book(uint256 _loanId, uint256 _gasLimit) external returns (address schedule_) {
        if (msg.sender != diamond || booked) revert Unauthorized();
        booked = true;
        IHederaScheduleService hss = IHederaScheduleService(address(0x16b));
        if (!hss.hasScheduleCapacity(expiry, _gasLimit)) revert NoCapacity();
        int64 code;
        (code, schedule_) = hss.scheduleCall(diamond, expiry, _gasLimit, 0, abi.encodeCall(ILoans.finalize, (_loanId)));
        if (code != HederaResponseCodes.SUCCESS || schedule_ == address(0)) revert BookingFailed(code);
    }

    function release() external {
        if (msg.sender != diamond || block.timestamp <= expiry || released) revert RefundUnavailable();
        released = true;
    }

    function withdrawRefund(address payable _receiver) external {
        if (msg.sender != funder || !released || _receiver == address(0)) revert RefundUnavailable();
        uint256 amount = address(this).balance;
        if (amount == 0) return;
        (bool ok,) = _receiver.call{value: amount}("");
        if (!ok) revert ILoans.NativeTransferFailed();
        emit RefundWithdrawn(funder, _receiver, amount);
    }
}

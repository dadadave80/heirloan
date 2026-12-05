// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ILoans} from "../../src/loans/ILoans.sol";

/// @dev Anvil does not implement Hedera's HSS precompile or execute native schedules.
contract BrowserTestHSS {
    function hasScheduleCapacity(uint256 _expiry, uint256 _gasLimit) external view returns (bool available_) {
        return _expiry > block.timestamp && _gasLimit != 0;
    }

    function scheduleCall(address _target, uint256 _expiry, uint256 _gasLimit, uint64 _value, bytes calldata _callData)
        external
        view
        returns (int64 response_, address schedule_)
    {
        require(
            _target != address(0) && _expiry > block.timestamp && _gasLimit != 0 && _value == 0
                && bytes4(_callData) == ILoans.finalize.selector
        );
        return (22, address(uint160(uint256(keccak256(abi.encode(msg.sender, _target, _expiry, _callData))))));
    }
}

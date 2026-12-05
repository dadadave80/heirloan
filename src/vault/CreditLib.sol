// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";

library CreditLib {
    /// @custom:storage-location erc7201:heirloan.storage.Credit
    struct State {
        mapping(address => Node) nodes;
        uint256 earned;
        uint256 outstanding;
    }

    struct Node {
        address parent;
        uint8 depth;
        bool isRoot;
        uint256 incoming;
        uint256 outgoing;
        uint256 earned;
        uint256 debt;
        uint256 activeLoan;
        address[] children;
    }

    function state() internal pure returns (State storage state_) {
        bytes32 slot = keccak256(abi.encode(uint256(keccak256("heirloan.storage.Credit")) - 1)) & ~bytes32(uint256(255));
        assembly ("memory-safe") { state_.slot := slot }
    }

    function limit(address _account) internal view returns (uint256 limit_) {
        Node storage n = state().nodes[_account];
        uint256 backing = n.isRoot ? ERC20Lib.balanceOf(_account) : n.incoming;
        return backing + n.earned - n.outgoing;
    }

    function freeCapacity(address _account) internal view returns (uint256 free_) {
        return limit(_account) - state().nodes[_account].debt;
    }
}

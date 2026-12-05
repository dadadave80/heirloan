// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {CreditLib} from "../vault/CreditLib.sol";
import {ICreditTree} from "./ICreditTree.sol";
import {TreeLib} from "./TreeLib.sol";

contract CreditTreeFacet is ICreditTree {
    function configureLimits(uint256 _edgeCap, uint256 _dailyCap, uint256 _lossThreshold, uint64 _window) external {
        TreeLib.configure(_edgeCap, _dailyCap, _lossThreshold, _window);
    }

    function resetBreaker() external {
        TreeLib.resetBreaker();
    }

    function sponsor(address _child, uint256 _delta, bytes32 _applicationId, uint64 _expiry, bytes calldata _consent)
        external
    {
        TreeLib.sponsor(_child, _delta, _applicationId, _expiry, _consent);
    }

    function revoke(address _child, uint256 _remaining) external {
        TreeLib.revoke(_child, _remaining);
    }

    function limits() external view returns (Limits memory limits_) {
        return TreeLib.limits();
    }

    function account(address _user) external view returns (Account memory account_) {
        CreditLib.Node storage node = CreditLib.state().nodes[_user];
        return Account(
            node.parent,
            node.depth,
            node.incoming,
            node.outgoing,
            ERC20Lib.balanceOf(_user),
            node.earned,
            node.debt,
            CreditLib.limit(_user),
            node.activeLoan
        );
    }

    function children(address _user, uint256 _cursor, uint256 _count)
        external
        view
        returns (address[] memory children_, uint256 next_)
    {
        address[] storage list = CreditLib.state().nodes[_user].children;
        if (_cursor >= list.length) return (new address[](0), list.length);
        uint256 remaining = list.length - _cursor;
        uint256 size = _count > remaining ? remaining : _count;
        children_ = new address[](size);
        for (uint256 i = 0; i < size; ++i) children_[i] = list[_cursor + i];
        next_ = _cursor + size;
    }
}

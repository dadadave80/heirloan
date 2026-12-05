// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {CreditLib} from "./CreditLib.sol";

library VaultLib {
    /// @custom:storage-location erc7201:heirloan.storage.Vault
    struct State {
        IERC20 token;
        mapping(address => bool) depositsEnabled;
        uint256 totalPayable;
        mapping(address => uint256) claims;
        address[] seeds;
    }

    error InvalidAccount(address account);
    error AssetTransferFailed(address account, uint256 amount);
    event SeedCapitalLoss(address indexed seed, uint256 amount);

    function state() internal pure returns (State storage state_) {
        bytes32 slot = keccak256(abi.encode(uint256(keccak256("heirloan.storage.Vault")) - 1)) & ~bytes32(uint256(255));
        assembly ("memory-safe") { state_.slot := slot }
    }

    function liquid() internal view returns (uint256 liquid_) {
        State storage s = state();
        uint256 cash = s.token.balanceOf(address(this));
        return cash > s.totalPayable ? cash - s.totalPayable : 0;
    }

    function pull(address _from, uint256 _amount) internal {
        if (_from == address(this) || _from == address(0)) revert InvalidAccount(_from);
        IERC20 token = state().token;
        uint256 payerBefore = token.balanceOf(_from);
        uint256 beforeBalance = token.balanceOf(address(this));
        if (
            !token.transferFrom(_from, address(this), _amount)
                || token.balanceOf(address(this)) != beforeBalance + _amount || payerBefore < _amount
                || token.balanceOf(_from) != payerBefore - _amount
        ) {
            revert AssetTransferFailed(_from, _amount);
        }
    }

    function pay(address _receiver, uint256 _amount) internal {
        if (_receiver == address(this) || _receiver == address(0)) revert InvalidAccount(_receiver);
        IERC20 token = state().token;
        uint256 beforeBalance = token.balanceOf(address(this));
        uint256 receiverBefore = token.balanceOf(_receiver);
        if (
            !token.transfer(_receiver, _amount) || beforeBalance < _amount
                || token.balanceOf(address(this)) != beforeBalance - _amount
                || token.balanceOf(_receiver) != receiverBefore + _amount
        ) {
            revert AssetTransferFailed(_receiver, _amount);
        }
    }

    function burnSeedLoss(address _root, uint256 _amount) internal {
        if (!CreditLib.state().nodes[_root].isRoot) revert InvalidAccount(_root);
        ERC20Lib._burn(_root, _amount);
        emit SeedCapitalLoss(_root, _amount);
    }
}

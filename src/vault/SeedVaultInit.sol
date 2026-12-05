// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {ERC4626Lib} from "@lattice/tokens/ERC4626/libraries/ERC4626Lib.sol";
import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";
import {VaultLib} from "./VaultLib.sol";

interface ISeedVaultHTS {
    function associateToken(address _account, address _token) external returns (int64 response_);
}

/// @notice Lattice initialization step, delegatecalled inside the Diamond's initializing window.
contract SeedVaultInit {
    error WrongNetwork(uint256 chainId);
    error AssociationFailed(int64 response);

    function init() public {
        if (block.chainid != 296) revert WrongNetwork(block.chainid);
        ERC20Lib.__ERC20_init("Heirloan Seed USDC", "hlUSDC");
        ERC4626Lib.registerInterface();
        IERC20 token = IERC20(address(429274));
        VaultLib.state().token = token;
        int64 response = ISeedVaultHTS(address(0x167)).associateToken(address(this), address(token));
        if (response != 22 && response != 194) revert AssociationFailed(response);
    }
}

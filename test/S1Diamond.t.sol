// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {AccessControl} from "@lattice/access/AccessControl.sol";
import {S1Diamond} from "../spikes/S1Diamond.s.sol";

contract S1DiamondTest is Test {
    function testProbeReadsRolesThroughDiamond() public {
        vm.chainId(296);
        address diamond = new S1Diamond().run(address(this));
        assertTrue(AccessControl(diamond).hasRole(bytes32(0), address(this)));
        assertFalse(AccessControl(diamond).hasRole(bytes32(0), address(123)));
    }

    function testRejectOtherChain() public {
        vm.chainId(295);
        S1Diamond probe = new S1Diamond();
        vm.expectRevert("requires Hedera testnet");
        probe.run(address(this));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {HeirloanAccess} from "../src/HeirloanAccess.sol";

contract HeirloanAccessTest is Test {
    function testFreshFacetHasNoImplicitAdmin() public {
        HeirloanAccess facet = new HeirloanAccess();
        assertFalse(facet.hasRole(bytes32(0), address(this)));
    }
}

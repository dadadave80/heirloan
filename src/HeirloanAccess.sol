// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccessControl} from "@lattice/access/AccessControl.sol";

/// @notice Role-management facet for the initial Heirloan Diamond deployment probe.
contract HeirloanAccess is AccessControl {}

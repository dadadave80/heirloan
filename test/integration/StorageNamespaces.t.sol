// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {
    DIAMOND_STORAGE_LOCATION,
    ERC165_STORAGE_LOCATION,
    ERC165_MAP_ICUT_SLOT,
    ERC165_MAP_ILOUPE_SLOT
} from "@diamond/libraries/DiamondLib.sol";
import {_ERC165_MAP_IERC165_SLOT} from "@diamond/libraries/ERC165Lib.sol";
import {
    ACCESS_CONTROL_STORAGE_SLOT,
    ERC165_MAP_IACCESSCONTROL_SLOT
} from "@lattice/access/libraries/AccessControlLib.sol";
import {
    CIRCUIT_BREAKER_STORAGE_SLOT,
    ERC165_MAP_ICIRCUITBREAKER_SLOT
} from "@lattice/security/libraries/CircuitBreakerLib.sol";
import {_REENTRANCY_GUARD_SLOT} from "@lattice/security/libraries/ReentrancyGuardLib.sol";
import {_INITIALIZABLE_SLOT} from "@lattice/utils/libraries/InitializableLib.sol";
import {ERC20_STORAGE_SLOT, ERC165_MAP_IERC20_SLOT} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {ERC4626_STORAGE_SLOT, ERC165_MAP_IERC4626_SLOT} from "@lattice/tokens/ERC4626/libraries/ERC4626Lib.sol";
import {CreditLib} from "../../src/vault/CreditLib.sol";
import {VaultLib} from "../../src/vault/VaultLib.sol";
import {TreeLib} from "../../src/tree/TreeLib.sol";
import {LoanLib} from "../../src/loans/LoanLib.sol";

contract StorageNamespacesTest is Test {
    function testProductStorageUsesDistinctErc7201Pages() public pure {
        CreditLib.State storage credit = CreditLib.state();
        VaultLib.State storage vault = VaultLib.state();
        TreeLib.Policy storage policy = TreeLib.policy();
        LoanLib.State storage loans = LoanLib.state();
        bytes32 creditSlot;
        bytes32 vaultSlot;
        bytes32 policySlot;
        bytes32 loansSlot;
        assembly ("memory-safe") {
            creditSlot := credit.slot
            vaultSlot := vault.slot
            policySlot := policy.slot
            loansSlot := loans.slot
        }
        bytes32[4] memory actual = [creditSlot, vaultSlot, policySlot, loansSlot];
        string[4] memory names = [
            string("heirloan.storage.Credit"),
            "heirloan.storage.Vault",
            "heirloan.storage.TreePolicy",
            "heirloan.storage.Loans"
        ];
        bytes32[15] memory reserved = [
            DIAMOND_STORAGE_LOCATION,
            ERC165_STORAGE_LOCATION,
            ERC165_MAP_ICUT_SLOT,
            ERC165_MAP_ILOUPE_SLOT,
            _ERC165_MAP_IERC165_SLOT,
            ACCESS_CONTROL_STORAGE_SLOT,
            ERC165_MAP_IACCESSCONTROL_SLOT,
            CIRCUIT_BREAKER_STORAGE_SLOT,
            ERC165_MAP_ICIRCUITBREAKER_SLOT,
            bytes32(_REENTRANCY_GUARD_SLOT),
            _INITIALIZABLE_SLOT,
            ERC20_STORAGE_SLOT,
            ERC165_MAP_IERC20_SLOT,
            ERC4626_STORAGE_SLOT,
            ERC165_MAP_IERC4626_SLOT
        ];
        bytes32 mask = ~bytes32(uint256(255));
        for (uint256 i; i < actual.length; ++i) {
            bytes32 expected = keccak256(abi.encode(uint256(keccak256(bytes(names[i]))) - 1)) & mask;
            assertEq(actual[i], expected, names[i]);
            for (uint256 j; j < i; ++j) assertNotEq(actual[i], actual[j]);
            for (uint256 j; j < reserved.length; ++j) assertNotEq(actual[i], reserved[j] & mask);
        }
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {AccessControl} from "@lattice/access/AccessControl.sol";
import {AccessControlDiamondCut} from "@lattice/governance/AccessControlDiamondCut.sol";
import {AccessControlDiamondCutLib} from "@lattice/governance/libraries/AccessControlDiamondCutLib.sol";
import {ILoans} from "../src/loans/ILoans.sol";
import {SeedVault} from "../src/vault/SeedVault.sol";

// Product creation receipt 0x95dde7fd21035ff3c383c5846dca89775511edbb1c1cdebe86caa20001cc05c6.
address constant REFUND_PRODUCT = 0xE0b2b709b8a2F796D765B83Efd4659443E0AFB19;
address constant REFUND_ADMIN = 0xc46A896cBf32Ba3212ebE12108345F30AC0a0Efd;
address constant ORIGINAL_LOANS = 0xa399e7d02677B771126128863658E54F6116f4A3;
// keccak256(abi.encode(functionSelectors)) for the Loans cut in that receipt, in deployment order.
bytes32 constant ORIGINAL_SELECTORS = 0x296f4dedf24573cb2b893b44843a8ddb18811c74fdfad604a65aebe0db3c7620;

// forge inspect Loans deployedBytecode, hashed for the reviewed 0.8.36 build.
bytes32 constant REFUND_LOANS_CODEHASH = 0x04959a222dea3a58f2e9577705620b4f45635e2599e4384ceee8ceec93571ccf;

library RefundUpgradeChecks {
    function verify() internal view returns (bytes4[] memory selectors_) {
        require(
            block.chainid == 296 && AccessControl(REFUND_PRODUCT).hasRole(bytes32(0), REFUND_ADMIN),
            "wrong chain or admin"
        );
        IDiamondLoupe loupe = IDiamondLoupe(REFUND_PRODUCT);
        selectors_ = loupe.facetFunctionSelectors(ORIGINAL_LOANS);
        require(keccak256(abi.encode(selectors_)) == ORIGINAL_SELECTORS, "original Loans cut required");
        for (uint256 i; i < selectors_.length; ++i) {
            require(loupe.facetAddress(selectors_[i]) == ORIGINAL_LOANS, "incorrect route");
        }
        require(SeedVault(REFUND_PRODUCT).asset() == address(429274), "unexpected asset");
        (uint256 b, uint256 g, uint256 x, uint256 q, uint256 c) = SeedVault(REFUND_PRODUCT).totals();
        require((b | g | x | q | c) == 0 && REFUND_PRODUCT.balance == 0, "nonempty product");
        // IDs are monotone from one. Closed loans and expired offers retain their records.
        require(
            ILoans(REFUND_PRODUCT).loan(1).status == ILoans.Status.None
                && ILoans(REFUND_PRODUCT).offerTerms(1).borrower == address(0),
            "existing lending history"
        );
    }
}

/// @dev Used only as the init delegatecall of an admin-authorized empty cut. The guarded inner
/// cut is atomic with the route/history checks. No new public selector is installed.
contract RefundUpgradeGate {
    function replaceLoans(FacetCut[] calldata _cut) external {
        require(address(this) == REFUND_PRODUCT && msg.sender == REFUND_ADMIN, "wrong upgrade context");
        RefundUpgradeChecks.verify();
        require(
            _cut.length == 1 && _cut[0].action == FacetCutAction.Replace && _cut[0].facetAddress != ORIGINAL_LOANS
                && _cut[0].facetAddress.codehash == REFUND_LOANS_CODEHASH
                && keccak256(abi.encode(_cut[0].functionSelectors)) == ORIGINAL_SELECTORS,
            "unexpected replacement"
        );
        AccessControlDiamondCutLib.diamondCut(_cut, address(0), msg.data[0:0]);
    }
}

contract UpgradeLoanRefunds is Script {
    function run() external returns (address replacement_, address gate_) {
        // The fork cannot execute HTS token redirects. This exact simulation stub is absent
        // from broadcast calldata; the on-chain gate reads native USDC again before replacing.
        if (vm.envOr("HEIRLOAN_FORK_MOCK_HTS", false)) {
            vm.mockCall(
                address(429274), abi.encodeWithSignature("balanceOf(address)", REFUND_PRODUCT), abi.encode(uint256(0))
            );
        }
        bytes4[] memory selectors = RefundUpgradeChecks.verify();
        require(
            keccak256(vm.getDeployedCode("Loans.sol:Loans")) == REFUND_LOANS_CODEHASH,
            "reviewed Loans artifact required"
        );
        vm.startBroadcast(REFUND_ADMIN);
        replacement_ = _artifact("Loans.sol:Loans", vm.envOr("HEIRLOAN_REFUND_LOANS", address(0)));
        gate_ = _artifact("UpgradeLoanRefunds.s.sol:RefundUpgradeGate", vm.envOr("HEIRLOAN_REFUND_GATE", address(0)));
        FacetCut[] memory route = new FacetCut[](1);
        route[0] = FacetCut(replacement_, FacetCutAction.Replace, selectors);
        AccessControlDiamondCut(REFUND_PRODUCT)
            .diamondCut(new FacetCut[](0), gate_, abi.encodeCall(RefundUpgradeGate.replaceLoans, (route)));
        vm.stopBroadcast();
        IDiamondLoupe loupe = IDiamondLoupe(REFUND_PRODUCT);
        require(loupe.facetFunctionSelectors(ORIGINAL_LOANS).length == 0, "old facet still routed");
        for (uint256 i; i < selectors.length; ++i) {
            require(loupe.facetAddress(selectors[i]) == replacement_, "replacement route mismatch");
        }
    }

    /// Recover a partially broadcast run by reusing an already-deployed, bytecode-identical artifact.
    function _artifact(string memory _artifactName, address _existing) private returns (address deployed_) {
        deployed_ = _existing == address(0) ? deployCode(_artifactName) : _existing;
        require(
            deployed_.code.length != 0 && deployed_.codehash == keccak256(vm.getDeployedCode(_artifactName)),
            "artifact code mismatch"
        );
    }
}

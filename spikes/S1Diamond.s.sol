// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {DiamondLoupeFacet} from "@diamond/facets/DiamondLoupeFacet.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {LatticeFactory} from "@lattice/LatticeFactory.sol";
import {LatticeRegistry} from "@lattice/LatticeRegistry.sol";
import {AccessControl} from "@lattice/access/AccessControl.sol";
import {AccessControlInit} from "@lattice/access/AccessControlInit.sol";
import {RecipeEntry} from "@lattice/interfaces/ILatticeFactory.sol";
import {HeirloanAccess} from "../src/HeirloanAccess.sol";

contract S1Diamond is Script {
    function run(address _admin) external returns (address diamond_) {
        require(block.chainid == 296, "requires Hedera testnet");
        require(_admin != address(0), "missing admin");
        vm.startBroadcast();
        LatticeRegistry registry = new LatticeRegistry(_admin);
        LatticeFactory factory = new LatticeFactory(registry, address(0), address(0));
        FacetCut[] memory cuts = _cuts();
        AccessControlInit init = new AccessControlInit();
        diamond_ = factory.deployStrict(
            new RecipeEntry[](0), cuts, address(init), abi.encodeCall(init.init, (_admin)), keccak256("Heirloan S1")
        );
        vm.stopBroadcast();
        require(AccessControl(diamond_).hasRole(bytes32(0), _admin), "missing Diamond admin");
        require(
            IDiamondLoupe(diamond_).facetAddress(AccessControl.hasRole.selector) == cuts[1].facetAddress,
            "incorrect facet"
        );
    }

    function _cuts() private returns (FacetCut[] memory cuts_) {
        DiamondLoupeFacet loupe = new DiamondLoupeFacet();
        HeirloanAccess access = new HeirloanAccess();

        bytes4[] memory inspect = new bytes4[](4);
        inspect[0] = IDiamondLoupe.facets.selector;
        inspect[1] = IDiamondLoupe.facetFunctionSelectors.selector;
        inspect[2] = IDiamondLoupe.facetAddresses.selector;
        inspect[3] = IDiamondLoupe.facetAddress.selector;
        bytes4[] memory readRole = new bytes4[](1);
        readRole[0] = AccessControl.hasRole.selector;
        cuts_ = new FacetCut[](2);
        cuts_[0] = FacetCut(address(loupe), FacetCutAction.Add, inspect);
        cuts_[1] = FacetCut(address(access), FacetCutAction.Add, readRole);
    }
}

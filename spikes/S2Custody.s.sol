// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {ILatticeFactory, RecipeEntry} from "@lattice/interfaces/ILatticeFactory.sol";
import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";

interface IS2HTS {
    function associateToken(address _account, address _token) external returns (int64 response_);
}

contract S2CustodyFacet {
    IERC20 internal constant USDC = IERC20(address(uint160(429274)));
    address private immutable admin;
    error Unauthorized();
    error AssociationFailed(int64 response);
    error InvalidTransfer();

    constructor(address _admin) {
        require(_admin != address(0), "missing admin");
        admin = _admin;
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    function associate() external onlyAdmin {
        int64 result = IS2HTS(address(0x167)).associateToken(address(this), address(USDC));
        if (result != 22 && result != 194) revert AssociationFailed(result);
    }

    function pull(uint256 _amount) external onlyAdmin {
        if (_amount == 0 || !USDC.transferFrom(msg.sender, address(this), _amount)) revert InvalidTransfer();
    }

    function pay(address _recipient, uint256 _amount) external onlyAdmin {
        if (_recipient == address(0) || _recipient == address(this) || _recipient == admin || _amount == 0) {
            revert InvalidTransfer();
        }
        if (!USDC.transfer(_recipient, _amount)) revert InvalidTransfer();
    }
}

contract S2Custody is Script {
    function run(address _admin, ILatticeFactory _factory, IDiamondLoupe _s1) external returns (address diamond_) {
        require(block.chainid == 296, "requires Hedera testnet");
        address loupe = _s1.facetAddress(IDiamondLoupe.facets.selector);
        bytes4[] memory inspect = _s1.facetFunctionSelectors(loupe);
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = S2CustodyFacet.associate.selector;
        selectors[1] = S2CustodyFacet.pull.selector;
        selectors[2] = S2CustodyFacet.pay.selector;
        vm.startBroadcast();
        S2CustodyFacet custody = new S2CustodyFacet(_admin);
        FacetCut[] memory cuts = new FacetCut[](2);
        cuts[0] = FacetCut(loupe, FacetCutAction.Add, inspect);
        cuts[1] = FacetCut(address(custody), FacetCutAction.Add, selectors);
        diamond_ = _factory.deployStrict(new RecipeEntry[](0), cuts, address(0), "", keccak256("Heirloan S2"));
        vm.stopBroadcast();
        require(IDiamondLoupe(diamond_).facetAddress(selectors[0]) == address(custody), "incorrect custody facet");
    }
}

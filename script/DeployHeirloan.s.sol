// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {DiamondLib, FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {ERC165Lib} from "@diamond/libraries/ERC165Lib.sol";
import {ERC165Facet} from "@diamond/facets/ERC165Facet.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {AccessControl} from "@lattice/access/AccessControl.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {AccessControlDiamondCut} from "@lattice/governance/AccessControlDiamondCut.sol";
import {ILatticeFactory, RecipeEntry} from "@lattice/interfaces/ILatticeFactory.sol";
import {SeedVault} from "../src/vault/SeedVault.sol";
import {SeedVaultInit} from "../src/vault/SeedVaultInit.sol";
import {ICreditTree} from "../src/tree/ICreditTree.sol";
import {ILoans} from "../src/loans/ILoans.sol";

/// @dev Used exclusively as the factory's initialization delegatecall. No initializer selector is routed.
contract HeirloanInit is SeedVaultInit {
    function initializeProduct(address _admin) external {
        AccessControlLib.__AccessControl_init(_admin);
        ERC165Lib.registerInterface();
        DiamondLib.registerInterface();
        init();
    }
}

contract DeployHeirloan is Script {
    address public constant FACTORY = 0xB4706aAf35D64Cc2ab9e67daAC1cad94101280a2;
    address public constant S1 = 0x9a98B81Fbf4ce94A78f74f1A1987F0182367800E;
    bytes32 private constant SALT = keccak256("Heirloan product v1");

    function predicted(address _admin) public view returns (address diamond_) {
        return ILatticeFactory(FACTORY).predict(_admin, SALT);
    }

    function run(address _admin) external returns (address diamond_) {
        require(block.chainid == 296, "Hedera testnet only");
        require(_admin != address(0) && AccessControl(S1).hasRole(0, _admin), "S1 admin required");
        address expected = predicted(_admin);
        require(expected.code.length == 0, "already deployed; verify existing receipts");
        // Foundry forks omit Hedera native services. This exact simulation stub never appears in broadcast calldata.
        if (vm.envOr("HEIRLOAN_FORK_MOCK_HTS", false)) {
            vm.mockCall(
                address(0x167),
                abi.encodeWithSignature("associateToken(address,address)", expected, address(429274)),
                abi.encode(int64(22))
            );
        }
        vm.startBroadcast(_admin);
        FacetCut[] memory cuts = new FacetCut[](7);
        IDiamondLoupe s1 = IDiamondLoupe(S1);
        cuts[0] = FacetCut(s1.facetAddress(IDiamondLoupe.facets.selector), FacetCutAction.Add, loupeSelectors());
        cuts[1] = FacetCut(s1.facetAddress(AccessControl.hasRole.selector), FacetCutAction.Add, roleSelectors());
        verifyS1(s1, cuts[0], cuts[1]);
        cuts[2] = FacetCut(
            deployCode("AccessControlDiamondCut.sol:AccessControlDiamondCut"),
            FacetCutAction.Add,
            single(AccessControlDiamondCut.diamondCut.selector)
        );
        cuts[3] = FacetCut(
            deployCode("ERC165Facet.sol:ERC165Facet"),
            FacetCutAction.Add,
            single(ERC165Facet.supportsInterface.selector)
        );
        cuts[4] = FacetCut(deployCode("SeedVault.sol:SeedVault"), FacetCutAction.Add, vaultSelectors());
        cuts[5] = FacetCut(deployCode("CreditTreeFacet.sol:CreditTreeFacet"), FacetCutAction.Add, treeSelectors());
        cuts[6] = FacetCut(deployCode("Loans.sol:Loans"), FacetCutAction.Add, loanSelectors());
        HeirloanInit init = new HeirloanInit();
        diamond_ = ILatticeFactory(FACTORY)
            .deployStrict(
                new RecipeEntry[](0), cuts, address(init), abi.encodeCall(init.initializeProduct, (_admin)), SALT
            );
        vm.stopBroadcast();
        require(diamond_ == expected && AccessControl(diamond_).hasRole(0, _admin), "invalid deployment");
        require(SeedVault(diamond_).asset() == address(429274), "incorrect USDC");
        require(IDiamondLoupe(diamond_).facetAddresses().length == cuts.length, "extra facet");
        checkCoverage(diamond_, cuts[0], "DiamondLoupeFacet.sol/DiamondLoupeFacet");
        checkCoverage(diamond_, cuts[1], "HeirloanAccess.sol/HeirloanAccess");
        checkCoverage(diamond_, cuts[2], "AccessControlDiamondCut.sol/AccessControlDiamondCut");
        checkCoverage(diamond_, cuts[3], "ERC165Facet.sol/ERC165Facet");
        checkCoverage(diamond_, cuts[4], "SeedVault.sol/SeedVault");
        checkCoverage(diamond_, cuts[5], "CreditTreeFacet.sol/CreditTreeFacet");
        checkCoverage(diamond_, cuts[6], "Loans.sol/Loans");
    }

    function verifyS1(IDiamondLoupe _s1, FacetCut memory _loupe, FacetCut memory _roles) private view {
        require(
            _loupe.facetAddress.codehash == keccak256(vm.getDeployedCode("DiamondLoupeFacet.sol:DiamondLoupeFacet")),
            "unexpected S1 loupe bytecode"
        );
        require(
            _roles.facetAddress.codehash == keccak256(vm.getDeployedCode("HeirloanAccess.sol:HeirloanAccess")),
            "unexpected S1 access bytecode"
        );
        for (uint256 i; i < _loupe.functionSelectors.length; ++i) {
            require(_s1.facetAddress(_loupe.functionSelectors[i]) == _loupe.facetAddress, "unexpected S1 loupe route");
        }
        // S1 routed hasRole alone. The checked facet bytecode implements the complete role interface.
        for (uint256 i; i < _roles.functionSelectors.length; ++i) {
            address route = _s1.facetAddress(_roles.functionSelectors[i]);
            require(
                route == _roles.facetAddress
                    || (route == address(0) && _roles.functionSelectors[i] != AccessControl.hasRole.selector),
                "unexpected S1 role route"
            );
        }
    }

    function checkCoverage(address _diamond, FacetCut memory _cut, string memory _artifact) private view {
        string memory artifact = vm.readFile(string.concat(vm.projectRoot(), "/out/", _artifact, ".json"));
        string[] memory signatures = vm.parseJsonKeys(artifact, ".methodIdentifiers");
        uint256 expectedCount;
        IDiamondLoupe loupe = IDiamondLoupe(_diamond);
        for (uint256 i; i < signatures.length; ++i) {
            bytes4 selector = bytes4(keccak256(bytes(signatures[i])));
            if (selector == bytes4(keccak256("exportSelectors()"))) continue;
            require(loupe.facetAddress(selector) == _cut.facetAddress, "missing artifact selector");
            ++expectedCount;
        }
        require(loupe.facetFunctionSelectors(_cut.facetAddress).length == expectedCount, "extra selector");
    }

    function single(bytes4 _selector) private pure returns (bytes4[] memory selectors_) {
        selectors_ = new bytes4[](1);
        selectors_[0] = _selector;
    }

    function loupeSelectors() private pure returns (bytes4[] memory selectors_) {
        selectors_ = new bytes4[](4);
        selectors_[0] = IDiamondLoupe.facetAddress.selector;
        selectors_[1] = IDiamondLoupe.facetAddresses.selector;
        selectors_[2] = IDiamondLoupe.facetFunctionSelectors.selector;
        selectors_[3] = IDiamondLoupe.facets.selector;
    }

    function roleSelectors() private pure returns (bytes4[] memory selectors_) {
        selectors_ = new bytes4[](5);
        selectors_[0] = AccessControl.getRoleAdmin.selector;
        selectors_[1] = AccessControl.grantRole.selector;
        selectors_[2] = AccessControl.hasRole.selector;
        selectors_[3] = AccessControl.renounceRole.selector;
        selectors_[4] = AccessControl.revokeRole.selector;
    }

    function vaultSelectors() private pure returns (bytes4[] memory selectors_) {
        selectors_ = new bytes4[](28);
        selectors_[0] = SeedVault.allowance.selector;
        selectors_[1] = SeedVault.approve.selector;
        selectors_[2] = SeedVault.asset.selector;
        selectors_[3] = SeedVault.balanceOf.selector;
        selectors_[4] = SeedVault.convertToAssets.selector;
        selectors_[5] = SeedVault.convertToShares.selector;
        selectors_[6] = SeedVault.decimals.selector;
        selectors_[7] = SeedVault.deposit.selector;
        selectors_[8] = SeedVault.maxDeposit.selector;
        selectors_[9] = SeedVault.maxMint.selector;
        selectors_[10] = SeedVault.maxRedeem.selector;
        selectors_[11] = SeedVault.maxWithdraw.selector;
        selectors_[12] = SeedVault.mint.selector;
        selectors_[13] = SeedVault.name.selector;
        selectors_[14] = SeedVault.previewDeposit.selector;
        selectors_[15] = SeedVault.previewMint.selector;
        selectors_[16] = SeedVault.previewRedeem.selector;
        selectors_[17] = SeedVault.previewWithdraw.selector;
        selectors_[18] = SeedVault.redeem.selector;
        selectors_[19] = SeedVault.setSeed.selector;
        selectors_[20] = SeedVault.symbol.selector;
        selectors_[21] = SeedVault.totalAssets.selector;
        selectors_[22] = SeedVault.totalSupply.selector;
        selectors_[23] = SeedVault.totals.selector;
        selectors_[24] = SeedVault.transfer.selector;
        selectors_[25] = SeedVault.transferFrom.selector;
        selectors_[26] = SeedVault.withdraw.selector;
        selectors_[27] = SeedVault.seeds.selector;
    }

    function treeSelectors() private pure returns (bytes4[] memory selectors_) {
        selectors_ = new bytes4[](7);
        selectors_[0] = ICreditTree.account.selector;
        selectors_[1] = ICreditTree.children.selector;
        selectors_[2] = ICreditTree.configureLimits.selector;
        selectors_[3] = ICreditTree.limits.selector;
        selectors_[4] = ICreditTree.resetBreaker.selector;
        selectors_[5] = ICreditTree.revoke.selector;
        selectors_[6] = ICreditTree.sponsor.selector;
    }

    function loanSelectors() private pure returns (bytes4[] memory selectors_) {
        selectors_ = new bytes4[](14);
        selectors_[0] = ILoans.borrow.selector;
        selectors_[1] = ILoans.claim.selector;
        selectors_[2] = ILoans.claimable.selector;
        selectors_[3] = ILoans.configureSchedule.selector;
        selectors_[4] = ILoans.confirmTerminalReceipt.selector;
        selectors_[5] = ILoans.finalize.selector;
        selectors_[6] = ILoans.fundSchedule.selector;
        selectors_[7] = ILoans.loan.selector;
        selectors_[8] = ILoans.offer.selector;
        selectors_[9] = ILoans.offerTerms.selector;
        selectors_[10] = ILoans.refundUnusedFunding.selector;
        selectors_[11] = ILoans.repay.selector;
        selectors_[12] = ILoans.scheduleConfig.selector;
        selectors_[13] = ILoans.setPremiumTreasury.selector;
    }
}

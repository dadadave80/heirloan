// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {LatticeRegistry} from "@lattice/LatticeRegistry.sol";
import {LatticeFactory} from "@lattice/LatticeFactory.sol";
import {DiamondLoupeFacet} from "@diamond/facets/DiamondLoupeFacet.sol";
import {AccessControl} from "@lattice/access/AccessControl.sol";
import {ERC20} from "@lattice/tokens/ERC20/ERC20.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {DeployHeirloan} from "../../script/DeployHeirloan.s.sol";

contract TestUSDC is ERC20 {
    function issue(address _receiver, uint256 _amount) external {
        ERC20Lib._mint(_receiver, _amount);
    }
}

contract S1Reference {
    address private immutable loupe;
    address private immutable access;

    constructor(address _loupe, address _access) {
        loupe = _loupe;
        access = _access;
    }

    function facetAddress(bytes4 _selector) external view returns (address facet_) {
        return _selector == AccessControl.hasRole.selector ? access : loupe;
    }

    function hasRole(bytes32 _role, address _admin) external pure returns (bool holds_) {
        return _role == bytes32(0) && _admin != address(0);
    }
}

abstract contract ProductDiamondFixture is Test {
    DeployHeirloan internal deployer;
    TestUSDC internal constant TOKEN = TestUSDC(address(429274));

    function deployProduct(address _admin) internal returns (address diamond_) {
        vm.chainId(296);
        deployer = new DeployHeirloan();
        LatticeFactory factory = new LatticeFactory(new LatticeRegistry(_admin), address(0), address(0));
        vm.etch(deployer.FACTORY(), address(factory).code);
        S1Reference referenceDiamond = new S1Reference(address(new DiamondLoupeFacet()), address(new AccessControl()));
        vm.etch(deployer.S1(), address(referenceDiamond).code);
        vm.etch(address(TOKEN), address(new TestUSDC()).code);
        vm.mockCall(
            address(0x167),
            abi.encodeWithSignature("associateToken(address,address)", deployer.predicted(_admin), address(TOKEN)),
            abi.encode(int64(22))
        );
        diamond_ = deployer.run(_admin);
        assertEq(diamond_, deployer.predicted(_admin));
        assertTrue(AccessControl(diamond_).hasRole(0, _admin));
    }
}

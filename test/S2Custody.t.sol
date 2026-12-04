// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {LatticeFactory} from "@lattice/LatticeFactory.sol";
import {LatticeRegistry} from "@lattice/LatticeRegistry.sol";
import {ERC20} from "@lattice/tokens/ERC20/ERC20.sol";
import {S1Diamond} from "../spikes/S1Diamond.s.sol";
import {IS2HTS, S2Custody, S2CustodyFacet} from "../spikes/S2Custody.s.sol";

contract S2TestHTS is IS2HTS {
    function associateToken(address _account, address _token) external view returns (int64 response_) {
        require(msg.sender == _account && _token == address(uint160(429274)), "incorrect call context");
        return 22;
    }
}

contract S2CustodyTest is Test {
    ERC20 private constant USDC = ERC20(address(uint160(429274)));
    S2CustodyFacet private probe;
    address private recipient = address(0xB0B);

    function setUp() public {
        vm.chainId(296);
        IDiamondLoupe s1 = IDiamondLoupe(new S1Diamond().run(address(this)));
        LatticeFactory factory = new LatticeFactory(new LatticeRegistry(address(this)), address(0), address(0));
        probe = S2CustodyFacet(new S2Custody().run(address(this), factory, s1));
        vm.etch(address(USDC), type(ERC20).runtimeCode);
        vm.etch(address(0x167), type(S2TestHTS).runtimeCode);
    }

    function testCustodyThroughDiamond() public {
        probe.associate();
        deal(address(USDC), address(this), 5);
        USDC.approve(address(probe), 5);
        probe.pull(5);
        assertEq(USDC.allowance(address(this), address(probe)), 0);
        assertEq(USDC.balanceOf(address(probe)), 5);
        probe.pay(recipient, 5);
        assertEq(USDC.balanceOf(address(probe)), 0);
        assertEq(USDC.balanceOf(recipient), 5);
    }

    function testRejectsUnauthorizedPaymentAndNonDistinctRecipient() public {
        vm.prank(recipient);
        vm.expectRevert(S2CustodyFacet.Unauthorized.selector);
        probe.pay(recipient, 5);
        vm.expectRevert(S2CustodyFacet.InvalidTransfer.selector);
        probe.pay(address(this), 5);
    }

    function testRejectsFailureCode() public {
        vm.mockCall(
            address(0x167), abi.encodeCall(IS2HTS.associateToken, (address(probe), address(USDC))), abi.encode(int64(1))
        );
        vm.expectRevert(abi.encodeWithSelector(S2CustodyFacet.AssociationFailed.selector, int64(1)));
        probe.associate();
    }
}

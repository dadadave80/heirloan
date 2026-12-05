// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {VaultHarness, VaultTestAsset, VaultTestHTS} from "./SeedVault.t.sol";

contract VaultHandler {
    VaultHarness private immutable vault;
    VaultTestAsset private immutable usdc;
    address private immutable seed;

    constructor(VaultHarness _vault, VaultTestAsset _usdc, address _seed) {
        vault = _vault;
        usdc = _usdc;
        seed = _seed;
        usdc.approve(address(vault), type(uint256).max);
    }

    function deposit(uint64 _assets, bool _other) external {
        usdc.give(address(this), _assets);
        vault.deposit(_assets, _other ? seed : address(this));
    }

    function exit(uint64 _amount, bool _other) external {
        address root = _other ? seed : address(this);
        vault.redeem(uint256(_amount) % (vault.maxRedeem(root) + 1), root, root);
    }

    function donate(uint64 _assets) external {
        usdc.give(address(vault), _assets);
    }
}

contract VaultInvariantTest is Test {
    VaultHarness private vault;
    VaultHandler private handler;
    VaultTestAsset private usdc = VaultTestAsset(address(429274));

    function setUp() public {
        vm.chainId(296);
        vm.etch(address(usdc), address(new VaultTestAsset()).code);
        vm.etch(address(0x167), address(new VaultTestHTS()).code);
        vault = new VaultHarness();
        vault.bootstrap(address(this));
        handler = new VaultHandler(vault, usdc, address(this));
        vault.setSeed(address(this), true);
        vault.setSeed(address(handler), true);
        vault.approve(address(handler), type(uint256).max);
        targetContract(address(handler));
    }

    function invariant_capitalBelongsToTheTwoFundedRoots() public view {
        (uint256 b, uint256 g, uint256 x, uint256 q, uint256 c) = vault.totals();
        assertEq(b, vault.balanceOf(address(this)) + vault.balanceOf(address(handler)));
        assertEq(vault.totalSupply(), b);
        assertGe(c + x, b + g + q);
    }
}

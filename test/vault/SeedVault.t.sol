// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {SeedVaultInit} from "../../src/vault/SeedVaultInit.sol";
import {CreditLib} from "../../src/vault/CreditLib.sol";
import {VaultLib} from "../../src/vault/VaultLib.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {InitializableLib} from "@lattice/utils/libraries/InitializableLib.sol";
import {ERC20} from "@lattice/tokens/ERC20/ERC20.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";

contract VaultTestAsset is ERC20 {
    function give(address _who, uint256 _amount) external {
        ERC20Lib._mint(_who, _amount);
    }
}

contract ShortPayAsset is VaultTestAsset {
    function transfer(address _to, uint256 _value) public override returns (bool ok_) {
        return ERC20Lib.transfer(_to, _value - 1);
    }
}

contract CallbackAsset is VaultTestAsset {
    function transferFrom(address _from, address _to, uint256 _amount) public override returns (bool ok_) {
        SeedVault(_to).deposit(0, _from);
        return ERC20Lib.transferFrom(_from, _to, _amount);
    }
}

contract VaultTestHTS {
    function associateToken(address _account, address _asset) external view returns (int64 code_) {
        require(_account == msg.sender && _asset == address(429274));
        return 22;
    }
}

contract VaultHarness is SeedVault, SeedVaultInit {
    function bootstrap(address _admin) external {
        bytes32 slot = InitializableLib.preInitializer();
        AccessControlLib.__AccessControl_init(_admin);
        init();
        InitializableLib.postInitializer(slot);
    }

    function reserve(uint256 _amount) external {
        VaultLib.state().totalPayable = _amount;
    }

    function namespaceSlots() external pure returns (bytes32 credit_, bytes32 vault_) {
        CreditLib.State storage credit = CreditLib.state();
        VaultLib.State storage funds = VaultLib.state();
        assembly ("memory-safe") {
            credit_ := credit.slot
            vault_ := funds.slot
        }
    }

    function occupy(address _root, uint256 _outgoing, uint256 _debt) external {
        CreditLib.state().nodes[_root].outgoing = _outgoing;
        CreditLib.state().nodes[_root].debt = _debt;
        CreditLib.state().outstanding = _debt;
    }

    function markChild(address _child, address _parent) external {
        CreditLib.state().nodes[_child].parent = _parent;
    }

    function recognizeLoss(address _root, uint256 _loss) external {
        VaultLib.burnSeedLoss(_root, _loss);
    }
}

contract SeedVaultTest is Test {
    VaultHarness internal vault;
    VaultTestAsset internal usdc = VaultTestAsset(address(429274));
    address internal alice = address(0xAA);
    address internal bob = address(0xBB);
    address internal spender = address(0xCC);

    function setUp() public {
        vm.chainId(296);
        vm.etch(address(usdc), address(new VaultTestAsset()).code);
        vm.etch(address(0x167), address(new VaultTestHTS()).code);
        vault = new VaultHarness();
        vault.bootstrap(address(this));
        vault.setSeed(alice, true);
        usdc.approve(address(vault), type(uint256).max);
    }

    function testFuzzDonationAndDelegatedExit(uint96 _amount, uint96 _donation, uint96 _exit) public {
        uint256 exit = bound(_exit, 0, _amount);
        usdc.give(address(vault), _donation);
        usdc.give(address(this), _amount);
        assertEq(vault.deposit(_amount, alice), _amount);
        assertEq(vault.totalAssets(), _amount);
        assertEq(vault.balanceOf(alice), _amount);
        assertEq(vault.totalSupply(), _amount);
        vm.prank(alice);
        vault.approve(spender, exit);
        vm.prank(spender);
        assertEq(vault.redeem(exit, bob, alice), exit);
        assertEq(vault.allowance(alice, spender), 0);
        assertEq(usdc.balanceOf(bob), exit);
        assertEq(vault.totalAssets(), _amount - exit);
        assertEq(usdc.balanceOf(address(vault)), uint256(_donation) + _amount - exit);
    }

    function testTwoRootsAndLocalLoss() public {
        vault.setSeed(bob, true);
        usdc.give(address(this), 100);
        vault.mint(70, alice);
        vault.deposit(30, bob);
        vault.occupy(alice, 30, 20);
        assertEq(vault.maxRedeem(alice), 20);
        vault.recognizeLoss(alice, 10);
        assertEq(vault.totalAssets(), 90);
        assertEq(vault.balanceOf(bob), 30);
        assertEq(vault.maxWithdraw(alice), 10);
        vault.setSeed(alice, false);
        assertEq(vault.maxMint(alice), 0);
        vm.prank(alice);
        vault.withdraw(10, alice, alice);
        assertEq(usdc.balanceOf(alice), 10);
    }

    function testMetadataPreviewsAndTotals() public view {
        assertEq(vault.name(), "Heirloan Seed USDC");
        assertEq(vault.symbol(), "hlUSDC");
        assertEq(vault.decimals(), 6);
        assertEq(vault.asset(), address(usdc));
        assertEq(vault.convertToShares(1), 1);
        assertEq(vault.convertToAssets(2), 2);
        assertEq(vault.previewMint(3), 3);
        assertEq(vault.previewRedeem(4), 4);
        assertEq(vault.previewWithdraw(5), 5);
        assertEq(vault.previewDeposit(6), 6);
        (uint256 b, uint256 g, uint256 x, uint256 q, uint256 c) = vault.totals();
        assertEq(b | g | x | q | c, 0);
        (bytes32 credit, bytes32 funds) = vault.namespaceSlots();
        assertEq(
            credit, keccak256(abi.encode(uint256(keccak256("heirloan.storage.Credit")) - 1)) & ~bytes32(uint256(255))
        );
        assertEq(
            funds, keccak256(abi.encode(uint256(keccak256("heirloan.storage.Vault")) - 1)) & ~bytes32(uint256(255))
        );
        assertTrue(credit != funds);
    }

    function testExitRequiresLiquidityAuthorizationAndExactTransfer() public {
        usdc.give(address(this), 15);
        vault.deposit(15, alice);
        vault.reserve(5);
        assertEq(vault.maxRedeem(alice), 10);
        vm.prank(alice);
        vm.expectRevert();
        vault.redeem(11, bob, alice);
        vm.prank(spender);
        vm.expectRevert();
        vault.withdraw(1, bob, alice);
        vm.prank(alice);
        vault.approve(spender, type(uint256).max);
        vm.etch(address(usdc), address(new ShortPayAsset()).code);
        vm.prank(spender);
        vm.expectRevert(abi.encodeWithSelector(VaultLib.AssetTransferFailed.selector, bob, 10));
        vault.redeem(10, bob, alice);
        assertEq(vault.balanceOf(alice), 15);
        assertEq(usdc.balanceOf(address(vault)), 15);
        assertEq(vault.allowance(alice, spender), type(uint256).max);
    }

    function testReentryAndInitialization() public {
        vm.expectRevert();
        vault.init();
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(SeedVaultInit.WrongNetwork.selector, 1));
        vault.init();
        vm.chainId(296);
        vm.etch(address(usdc), address(new CallbackAsset()).code);
        vm.expectRevert(bytes4(keccak256("ReentrancyGuardReentrantCall()")));
        vault.deposit(1, alice);
        assertEq(vault.balanceOf(alice), 0);
    }

    function testSeedsRetainDisabledRootsWithoutDuplicates() public {
        vault.setSeed(bob, false);
        vault.setSeed(bob, true);
        vault.setSeed(alice, false);
        (address[] memory page, uint256 next) = vault.seeds(0, 1);
        assertEq(page.length, 1);
        assertEq(page[0], alice);
        assertEq(next, 1);
        vault.setSeed(alice, true);
        vault.setSeed(bob, true);
        (page, next) = vault.seeds(next, type(uint256).max);
        assertEq(page.length, 1);
        assertEq(page[0], bob);
        assertEq(next, 2);
        (page, next) = vault.seeds(type(uint256).max, 1);
        assertEq(page.length, 0);
        assertEq(next, 2);
        (page, next) = vault.seeds(1, 0);
        assertEq(page.length, 0);
        assertEq(next, 1);
    }

    function testOnlyRootsAndAdminCanConfigure() public {
        assertEq(vault.maxDeposit(bob), 0);
        vm.expectRevert();
        vault.deposit(0, bob);
        vm.prank(bob);
        vm.expectRevert();
        vault.setSeed(bob, true);
        vault.markChild(bob, alice);
        vm.expectRevert();
        vault.setSeed(bob, true);
        vm.expectRevert();
        vault.transfer(bob, 0);
        vm.expectRevert();
        vault.transferFrom(alice, bob, 0);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccessControlLib, DEFAULT_ADMIN_ROLE} from "@lattice/access/libraries/AccessControlLib.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {ReentrancyGuard} from "@lattice/security/ReentrancyGuard.sol";
import {CreditLib} from "./CreditLib.sol";
import {VaultLib} from "./VaultLib.sol";

/// @notice Restricted ERC-4626. One share represents one surviving unit of its seed's base budget.
contract SeedVault is IERC4626, ReentrancyGuard {
    event SeedConfigured(address indexed seed, bool enabled);
    error SharesNontransferable();

    function setSeed(address _seed, bool _enabled) external {
        AccessControlLib.checkRole(DEFAULT_ADMIN_ROLE);
        CreditLib.Node storage n = CreditLib.state().nodes[_seed];
        if (_seed == address(0) || _seed == address(this) || n.parent != address(0)) {
            revert VaultLib.InvalidAccount(_seed);
        }
        if (_enabled && !n.isRoot) {
            n.isRoot = true;
            VaultLib.state().seeds.push(_seed);
        }
        VaultLib.state().depositsEnabled[_seed] = _enabled;
        emit SeedConfigured(_seed, _enabled);
    }

    /// @notice Roots in first-approval order, including those currently closed to deposits.
    function seeds(uint256 _cursor, uint256 _count) external view returns (address[] memory seeds_, uint256 next_) {
        address[] storage roots = VaultLib.state().seeds;
        if (_cursor >= roots.length) return (new address[](0), roots.length);
        uint256 remaining = roots.length - _cursor;
        uint256 size = _count < remaining ? _count : remaining;
        seeds_ = new address[](size);
        for (uint256 i; i < size; ++i) seeds_[i] = roots[_cursor + i];
        return (seeds_, _cursor + size);
    }

    function totals()
        external
        view
        returns (uint256 base_, uint256 earned_, uint256 principal_, uint256 payable_, uint256 cash_)
    {
        CreditLib.State storage c = CreditLib.state();
        VaultLib.State storage v = VaultLib.state();
        return (totalAssets(), c.earned, c.outstanding, v.totalPayable, v.token.balanceOf(address(this)));
    }

    function name() external view returns (string memory name_) {
        return ERC20Lib.name();
    }

    function symbol() external view returns (string memory symbol_) {
        return ERC20Lib.symbol();
    }

    function decimals() external pure returns (uint8 decimals_) {
        return 6;
    }

    function asset() external view returns (address asset_) {
        return address(VaultLib.state().token);
    }

    function totalSupply() external view returns (uint256 supply_) {
        return ERC20Lib.totalSupply();
    }

    function totalAssets() public view returns (uint256 assets_) {
        return ERC20Lib.totalSupply();
    }

    function balanceOf(address _owner) external view returns (uint256 shares_) {
        return ERC20Lib.balanceOf(_owner);
    }

    function allowance(address _owner, address _spender) external view returns (uint256 shares_) {
        return ERC20Lib.allowance(_owner, _spender);
    }

    function approve(address _spender, uint256 _value) external returns (bool approved_) {
        return ERC20Lib.approve(_spender, _value);
    }

    function transfer(address _to, uint256 _value) external pure returns (bool transferred_) {
        revert SharesNontransferable();
    }

    function transferFrom(address _from, address _to, uint256 _value) external pure returns (bool transferred_) {
        revert SharesNontransferable();
    }

    function convertToShares(uint256 _assets) external pure returns (uint256 shares_) {
        return _assets;
    }

    function convertToAssets(uint256 _shares) external pure returns (uint256 assets_) {
        return _shares;
    }

    function previewDeposit(uint256 _assets) external pure returns (uint256 shares_) {
        return _assets;
    }

    function previewMint(uint256 _shares) external pure returns (uint256 assets_) {
        return _shares;
    }

    function previewWithdraw(uint256 _assets) external pure returns (uint256 shares_) {
        return _assets;
    }

    function previewRedeem(uint256 _shares) external pure returns (uint256 assets_) {
        return _shares;
    }

    function maxDeposit(address _receiver) public view returns (uint256 assets_) {
        return VaultLib.state().depositsEnabled[_receiver] ? type(uint256).max - totalAssets() : 0;
    }

    function maxMint(address _receiver) external view returns (uint256 shares_) {
        return maxDeposit(_receiver);
    }

    function maxWithdraw(address _owner) public view returns (uint256 assets_) {
        uint256 shares = ERC20Lib.balanceOf(_owner);
        if (shares == 0) return 0;
        uint256 capacity = CreditLib.freeCapacity(_owner);
        uint256 cash = VaultLib.liquid();
        uint256 unlocked = shares < capacity ? shares : capacity;
        return unlocked < cash ? unlocked : cash;
    }

    function maxRedeem(address _owner) external view returns (uint256 shares_) {
        return maxWithdraw(_owner);
    }

    function deposit(uint256 _assets, address _receiver) external nonReentrant returns (uint256 shares_) {
        uint256 limit = maxDeposit(_receiver);
        if (_assets > limit || !VaultLib.state().depositsEnabled[_receiver]) {
            revert ERC4626ExceededMaxDeposit(_receiver, _assets, limit);
        }
        _deposit(_receiver, _assets);
        return _assets;
    }

    function mint(uint256 _shares, address _receiver) external nonReentrant returns (uint256 assets_) {
        uint256 limit = maxDeposit(_receiver);
        if (_shares > limit || !VaultLib.state().depositsEnabled[_receiver]) {
            revert ERC4626ExceededMaxMint(_receiver, _shares, limit);
        }
        _deposit(_receiver, _shares);
        return _shares;
    }

    function withdraw(uint256 _assets, address _receiver, address _owner)
        external
        nonReentrant
        returns (uint256 shares_)
    {
        uint256 limit = maxWithdraw(_owner);
        if (_assets > limit) revert ERC4626ExceededMaxWithdraw(_owner, _assets, limit);
        _withdraw(_owner, _receiver, _assets);
        return _assets;
    }

    function redeem(uint256 _shares, address _receiver, address _owner)
        external
        nonReentrant
        returns (uint256 assets_)
    {
        uint256 limit = maxWithdraw(_owner);
        if (_shares > limit) revert ERC4626ExceededMaxRedeem(_owner, _shares, limit);
        _withdraw(_owner, _receiver, _shares);
        return _shares;
    }

    function _deposit(address _receiver, uint256 _amount) private {
        VaultLib.pull(msg.sender, _amount);
        ERC20Lib._mint(_receiver, _amount);
        emit Deposit(msg.sender, _receiver, _amount, _amount);
    }

    function _withdraw(address _owner, address _receiver, uint256 _amount) private {
        if (msg.sender != _owner) {
            uint256 allowanceBefore = ERC20Lib.allowance(_owner, msg.sender);
            ERC20Lib._spendAllowance(_owner, msg.sender, _amount);
            uint256 remaining = ERC20Lib.allowance(_owner, msg.sender);
            if (remaining != allowanceBefore) emit Approval(_owner, msg.sender, remaining);
        }
        ERC20Lib._burn(_owner, _amount);
        VaultLib.pay(_receiver, _amount);
        emit Withdraw(msg.sender, _receiver, _owner, _amount, _amount);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {SeedVault} from "../../src/vault/SeedVault.sol";
import {ICreditTree} from "../../src/tree/ICreditTree.sol";
import {ILoans} from "../../src/loans/ILoans.sol";
import {TestUSDC} from "../integration/ProductDiamondFixture.sol";

/// Drives two independent roots, an intermediate sponsor and two leaf borrowers through the Diamond.
contract LendingHandler is Test {
    SeedVault private immutable vault;
    ICreditTree private immutable tree;
    ILoans private immutable loans;
    TestUSDC private constant TOKEN = TestUSDC(address(429274));
    address[5] public actors;
    address public constant TREASURY = address(0x7EA5);

    uint256 private nonce;
    uint256 public cash;
    uint256 public deposits;
    uint256 public donations;
    uint256 public exits;
    uint256 public principalLost;
    uint256 public creditsAwarded;
    uint256 public premiumsReceived;
    uint256 public paidClaims;

    constructor(address _diamond) {
        vault = SeedVault(_diamond);
        tree = ICreditTree(_diamond);
        loans = ILoans(_diamond);
        for (uint256 i; i < actors.length; ++i) {
            actors[i] = vm.addr(i + 1);
            vm.prank(actors[i]);
            TOKEN.approve(_diamond, type(uint256).max);
        }
        TOKEN.approve(_diamond, type(uint256).max);
    }

    function nextId() private returns (bytes32 id_) {
        return bytes32(++nonce);
    }

    function seedForest() external {
        deposit(0, 10000);
        deposit(1, 10000);
        _firstEdge(0, 2, 6000);
        _firstEdge(2, 3, 3000);
        _firstEdge(1, 4, 6000);
    }

    function _firstEdge(uint256 _parent, uint256 _child, uint256 _amount) private {
        uint64 expiry = uint64(block.timestamp + 100);
        bytes32 app = nextId();
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Heirloan"),
                keccak256("1"),
                block.chainid,
                address(tree)
            )
        );
        bytes32 terms = keccak256(
            abi.encode(
                keccak256("Sponsorship(address sponsor,address child,bytes32 applicationId,uint64 expiry)"),
                actors[_parent],
                actors[_child],
                app,
                expiry
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_child + 1, keccak256(abi.encodePacked(hex"1901", domain, terms)));
        vm.prank(actors[_parent]);
        tree.sponsor(actors[_child], _amount, app, expiry, abi.encodePacked(r, s, v));
    }

    function deposit(uint8 _which, uint32 _amount) public {
        TOKEN.issue(address(this), _amount);
        vault.deposit(_amount, actors[_which % 2]);
        cash += _amount;
        deposits += _amount;
    }

    function donate(uint32 _amount) external {
        TOKEN.issue(address(this), _amount);
        TOKEN.transfer(address(vault), _amount);
        cash += _amount;
        donations += _amount;
    }

    function withdraw(uint8 _which, uint32 _amount) external {
        address seed = actors[_which % 2];
        uint256 amount = _min(_amount, vault.maxWithdraw(seed));
        vm.prank(seed);
        vault.withdraw(amount, seed, seed);
        cash -= amount;
        exits += amount;
    }

    function _min(uint256 _a, uint256 _b) private pure returns (uint256 min_) {
        return _a < _b ? _a : _b;
    }

    function adjustEdge(uint8 _which, uint32 _raw, bool _increase) external {
        address child = actors[2 + _which % 3];
        ICreditTree.Account memory c = tree.account(child);
        ICreditTree.Account memory p = tree.account(c.parent);
        uint256 slack = _increase ? p.limit - p.debt : _min(c.limit - c.debt, c.incoming);
        if (slack == 0) return;
        uint256 amount = 1 + _raw % slack;
        bytes32 app = nextId();
        vm.prank(c.parent);
        if (_increase) tree.sponsor(child, amount, app, 0, "");
        else tree.revoke(child, c.incoming - amount);
    }

    function borrow(uint8 _which, uint32 _raw, uint16 _fee) external {
        address borrower = actors[_which % actors.length];
        ICreditTree.Account memory a = tree.account(borrower);
        if (a.activeLoan != 0 || a.limit == 0) return;
        uint256 amount = 1 + _raw % a.limit;
        uint256 fee = 1 + uint256(_fee);
        bytes32 app = nextId();
        vm.prank(a.parent == address(0) ? borrower : a.parent);
        uint256 offerId = loans.offer(borrower, amount, 60, fee, uint64(block.timestamp + 30), app);
        loans.fundSchedule{value: 3e8}(offerId);
        vm.prank(borrower);
        uint256 loanId = loans.borrow(offerId, fee);
        ILoans.Loan memory loan = loans.loan(loanId);
        assertEq(loan.principal, amount);
        assertEq(loan.protocolPremium + loan.delegationPremium, fee);
        cash -= amount;
    }

    function repay(uint8 _which) external {
        address borrower = actors[_which % actors.length];
        ICreditTree.Account memory a = tree.account(borrower);
        if (a.activeLoan == 0) return;
        ILoans.Loan memory l = loans.loan(a.activeLoan);
        if (block.timestamp >= l.due) return;
        uint256 fee = l.protocolPremium + l.delegationPremium;
        TOKEN.issue(borrower, fee);
        vm.prank(borrower);
        loans.repay(a.activeLoan);
        uint256 delta = tree.account(borrower).earned - a.earned;
        assertLe(delta, l.protocolPremium);
        cash += fee + l.principal;
        creditsAwarded += delta;
        premiumsReceived += fee;
    }

    function defaultLoan(uint8 _which) external {
        uint256 index = _which % actors.length;
        ICreditTree.Account memory borrower = tree.account(actors[index]);
        if (borrower.activeLoan == 0) return;
        uint256 due = loans.loan(borrower.activeLoan).due;
        if (block.timestamp < due) vm.warp(due);
        uint256[5] memory beforeLimit;
        for (uint256 i; i < actors.length; ++i) beforeLimit[i] = tree.account(actors[i]).limit;
        uint256 otherRoot = index == 1 || index == 4 ? 0 : 1;
        bytes32 otherBefore = keccak256(abi.encode(tree.account(actors[otherRoot])));
        loans.finalize(borrower.activeLoan);
        assertEq(keccak256(abi.encode(tree.account(actors[otherRoot]))), otherBefore);
        for (uint256 i; i < actors.length; ++i) {
            assertEq(tree.account(actors[i]).limit, beforeLimit[i] - (i == index ? borrower.debt : 0));
        }
        principalLost += borrower.debt;
    }

    function claim(uint8 _which) external {
        address recipient = _which % 6 == 5 ? TREASURY : actors[_which % 6];
        uint256 due = loans.claimable(recipient);
        vm.prank(recipient);
        assertEq(loans.claim(recipient), due);
        paidClaims += due;
        cash -= due;
    }
}

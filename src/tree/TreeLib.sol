// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {CircuitBreakerLib} from "@lattice/security/libraries/CircuitBreakerLib.sol";
import {ECDSA} from "@lattice/utils/libraries/ECDSA.sol";
import {CreditLib} from "../vault/CreditLib.sol";
import {ICreditTree} from "./ICreditTree.sol";

library TreeLib {
    bytes32 internal constant SLOT = 0x99a5cc45a10b68bc9674886ad86f4e722b8343c87181605850a8bb6584453100;
    bytes32 internal constant BREAKER = keccak256("heirloan.credit.defaultLoss");
    bytes32 private constant DOMAIN =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant SPONSORSHIP =
        keccak256("Sponsorship(address sponsor,address child,bytes32 applicationId,uint64 expiry)");

    struct Daily {
        uint256 day;
        uint256 gross;
    }

    struct Loss {
        uint256 timestamp;
        uint256 cumulative;
    }

    /// @custom:storage-location erc7201:heirloan.storage.TreePolicy
    struct Policy {
        uint256 edgeCap;
        uint256 dailyCap;
        mapping(address => Daily) increases;
        mapping(bytes32 => bool) applied;
        Loss[] losses;
    }

    function policy() internal pure returns (Policy storage state_) {
        assembly ("memory-safe") { state_.slot := SLOT }
    }

    function requireRiskOpen() internal view {
        if (policy().edgeCap == 0) revert ICreditTree.InvalidLimits();
        CircuitBreakerLib.checkNotTripped(BREAKER);
    }

    function limits() internal view returns (ICreditTree.Limits memory limits_) {
        Policy storage p = policy();
        (uint256 threshold, uint48 window) = CircuitBreakerLib.getThreshold(BREAKER);
        return ICreditTree.Limits(p.edgeCap, p.dailyCap, threshold, window, CircuitBreakerLib.isTripped(BREAKER));
    }

    function configure(uint256 _edgeCap, uint256 _dailyCap, uint256 _lossThreshold, uint64 _window) internal {
        AccessControlLib.checkRole(bytes32(0));
        if (_edgeCap == 0 || _dailyCap == 0 || _lossThreshold == 0 || _window == 0 || _window > type(uint48).max) {
            revert ICreditTree.InvalidLimits();
        }
        CircuitBreakerLib.checkNotTripped(BREAKER);
        CircuitBreakerLib._setThreshold(BREAKER, _lossThreshold, uint48(_window));
        Policy storage p = policy();
        p.edgeCap = _edgeCap;
        p.dailyCap = _dailyCap;
        tripIfNeeded(p, _lossThreshold, _window, 0);
        emit ICreditTree.LimitsConfigured(_edgeCap, _dailyCap, _lossThreshold, _window);
    }

    function resetBreaker() internal {
        AccessControlLib.checkRole(bytes32(0));
        (, uint48 window) = CircuitBreakerLib.getThreshold(BREAKER);
        Loss[] storage losses = policy().losses;
        if (!CircuitBreakerLib.isTripped(BREAKER) || block.timestamp - losses[losses.length - 1].timestamp < window) {
            revert ICreditTree.BreakerCooldown();
        }
        CircuitBreakerLib._reset(BREAKER);
        emit ICreditTree.RiskResumed(msg.sender);
    }

    function recordLoss(uint256 _loanId, uint256 _amount) internal {
        Policy storage p = policy();
        Loss[] storage losses = p.losses;
        uint256 count = losses.length;
        if (count != 0 && losses[count - 1].timestamp == block.timestamp) {
            losses[count - 1].cumulative += _amount;
        } else {
            uint256 prior = count == 0 ? 0 : losses[count - 1].cumulative;
            losses.push(Loss(block.timestamp, prior + _amount));
        }
        if (!CircuitBreakerLib.isTripped(BREAKER)) {
            (uint256 threshold, uint48 window) = CircuitBreakerLib.getThreshold(BREAKER);
            tripIfNeeded(p, threshold, window, _loanId);
        }
    }

    function tripIfNeeded(Policy storage _policy, uint256 _threshold, uint64 _window, uint256 _loanId) private {
        Loss[] storage losses = _policy.losses;
        uint256 count = losses.length;
        if (count == 0 || _threshold == 0) return;
        uint256 lo;
        uint256 hi = count;
        // Find the first observation strictly inside the trailing window.
        while (lo < hi) {
            uint256 mid = lo + (hi - lo) / 2;
            if (block.timestamp - losses[mid].timestamp >= _window) lo = mid + 1;
            else hi = mid;
        }
        uint256 rolling = losses[count - 1].cumulative - (lo == 0 ? 0 : losses[lo - 1].cumulative);
        if (rolling >= _threshold) {
            CircuitBreakerLib._recordObservation(BREAKER, _threshold);
            emit ICreditTree.RiskPaused(_loanId, rolling);
        }
    }

    function sponsor(address _child, uint256 _delta, bytes32 _applicationId, uint64 _expiry, bytes calldata _consent)
        internal
    {
        requireRiskOpen();
        CreditLib.Node storage parent = CreditLib.state().nodes[msg.sender];
        CreditLib.Node storage child = CreditLib.state().nodes[_child];
        if (
            _child == address(0) || _child == msg.sender || _delta == 0 || child.isRoot
                || (!parent.isRoot && parent.parent == address(0))
        ) revert ICreditTree.InvalidSponsorship(msg.sender, _child);
        if (child.parent == address(0)) {
            if (parent.depth >= 8) revert ICreditTree.DepthExceeded(msg.sender);
            if (block.timestamp > _expiry || signer(_child, _applicationId, _expiry, _consent) != _child) {
                revert ICreditTree.InvalidConsent(_child);
            }
            child.parent = msg.sender;
            child.depth = parent.depth + 1;
            parent.children.push(_child);
        } else if (child.parent != msg.sender) {
            revert ICreditTree.InvalidSponsorship(msg.sender, _child);
        }
        Policy storage p = policy();
        bytes32 key = keccak256(abi.encode(msg.sender, _child, _applicationId));
        if (_applicationId == 0 || p.applied[key]) revert ICreditTree.InvalidApplication(_applicationId);
        p.applied[key] = true;
        uint256 available = CreditLib.freeCapacity(msg.sender);
        if (_delta > available) revert ICreditTree.CapacityExceeded(msg.sender, _delta, available);
        uint256 old = child.incoming;
        uint256 next = old + _delta;
        if (next > p.edgeCap) revert ICreditTree.EdgeCapExceeded(next, p.edgeCap);
        chargeDaily(p, _delta);
        child.incoming = next;
        parent.outgoing += _delta;
        emit ICreditTree.DelegationChanged(msg.sender, _child, _applicationId, old, next);
    }

    function chargeDaily(Policy storage _policy, uint256 _delta) private {
        Daily storage usage = _policy.increases[msg.sender];
        uint256 today = block.timestamp / 1 days;
        if (usage.day != today) {
            usage.day = today;
            usage.gross = 0;
        }
        uint256 remaining = usage.gross >= _policy.dailyCap ? 0 : _policy.dailyCap - usage.gross;
        if (_delta > remaining) revert ICreditTree.DailyCapExceeded(msg.sender, _delta, remaining);
        usage.gross += _delta;
    }

    function signer(address _child, bytes32 _applicationId, uint64 _expiry, bytes calldata _consent)
        private
        view
        returns (address signer_)
    {
        bytes32 domain =
            keccak256(abi.encode(DOMAIN, keccak256("Heirloan"), keccak256("1"), block.chainid, address(this)));
        bytes32 consent = keccak256(abi.encode(SPONSORSHIP, msg.sender, _child, _applicationId, _expiry));
        return ECDSA.recover(keccak256(abi.encodePacked(hex"1901", domain, consent)), _consent);
    }

    function revoke(address _child, uint256 _remaining) internal {
        CreditLib.Node storage child = CreditLib.state().nodes[_child];
        if (child.parent != msg.sender) revert ICreditTree.InvalidSponsorship(msg.sender, _child);
        uint256 old = child.incoming;
        if (_remaining >= old) revert ICreditTree.InvalidRemaining(_remaining, old);
        uint256 reduction = old - _remaining;
        uint256 free = CreditLib.freeCapacity(_child);
        if (reduction > free) revert ICreditTree.CapacityExceeded(_child, reduction, free);
        child.incoming = _remaining;
        CreditLib.state().nodes[msg.sender].outgoing -= reduction;
        emit ICreditTree.DelegationChanged(msg.sender, _child, 0, old, _remaining);
    }
}

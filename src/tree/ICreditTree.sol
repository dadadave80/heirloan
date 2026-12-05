// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface ICreditTree {
    struct Account {
        address parent;
        uint8 depth;
        uint256 incoming;
        uint256 outgoing;
        uint256 base;
        uint256 earned;
        uint256 debt;
        uint256 limit;
        uint256 activeLoan;
    }

    struct Limits {
        uint256 edgeCap;
        uint256 dailyCap;
        uint256 lossThreshold;
        uint64 window;
        bool paused;
    }

    event DelegationChanged(
        address indexed parent,
        address indexed child,
        bytes32 indexed applicationId,
        uint256 oldAmount,
        uint256 newAmount
    );
    event LimitsConfigured(uint256 edgeCap, uint256 dailyCap, uint256 lossThreshold, uint64 window);
    event RiskPaused(uint256 indexed triggerLoan, uint256 loss);
    event RiskResumed(address indexed admin);

    error InvalidLimits();
    error InvalidSponsorship(address parent, address child);
    error InvalidApplication(bytes32 applicationId);
    error InvalidConsent(address child);
    error CapacityExceeded(address user, uint256 requested, uint256 available);
    error EdgeCapExceeded(uint256 requested, uint256 cap);
    error DailyCapExceeded(address sponsor, uint256 delta, uint256 remaining);
    error DepthExceeded(address sponsor);
    error InvalidRemaining(uint256 target, uint256 current);
    error BreakerCooldown();

    function configureLimits(uint256 _edgeCap, uint256 _dailyCap, uint256 _lossThreshold, uint64 _window) external;
    function resetBreaker() external;
    function sponsor(address _child, uint256 _delta, bytes32 _applicationId, uint64 _expiry, bytes calldata _consent)
        external;
    function revoke(address _child, uint256 _remaining) external;
    function account(address _user) external view returns (Account memory account_);
    function children(address _user, uint256 _cursor, uint256 _count)
        external
        view
        returns (address[] memory children_, uint256 next_);
    function limits() external view returns (Limits memory limits_);
}

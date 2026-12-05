// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface ILoans {
    enum Status {
        None,
        Active,
        Repaid,
        Defaulted
    }

    struct ScheduleConfig {
        uint64 margin;
        uint256 gasLimit;
        uint256 reserve;
    }

    struct Offer {
        address borrower;
        address sponsor;
        address treasury;
        bytes32 applicationId;
        uint256 principal;
        uint256 interest;
        uint64 term;
        uint64 expiresAt;
        ScheduleConfig config;
        address funder;
        uint256 loanId;
    }

    struct Loan {
        address borrower;
        address sponsor;
        address treasury;
        address payer;
        address schedule;
        uint256 principal;
        uint256 protocolPremium;
        uint256 delegationPremium;
        uint256 due;
        Status status;
    }

    error InvalidAccount();
    error InvalidTerms();
    error UnauthorizedBorrower();
    error OfferUnavailable(uint256 offerId);
    error DuplicateApplication();
    error InsufficientCapacity();
    error InvalidLoan(uint256 loanId);
    error ReceiptConflict(uint256 loanId, bytes32 confirmed);
    error InvalidLoanTime(uint256 loanId);
    error InvalidFunding();
    error NativeTransferFailed();
    event ScheduleConfigured(uint64 margin, uint256 gasLimit, uint256 reserveTinybars);
    event PremiumTreasurySet(address indexed treasury);
    event Offered(
        uint256 indexed offerId,
        address indexed borrower,
        address indexed sponsor,
        bytes32 applicationId,
        uint256 principal,
        uint64 term,
        uint256 interest,
        uint64 expiresAt
    );
    event ScheduleFunded(uint256 indexed offerId, address indexed funder, uint256 reserveTinybars);
    event UnusedFundingReturned(
        uint256 indexed offerId, address indexed funder, address indexed receiver, uint256 reserveTinybars
    );
    event Borrowed(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 indexed offerId,
        uint256 principal,
        uint256 due,
        uint256 protocolPremium,
        uint256 delegationPremium
    );
    event Scheduled(
        uint256 indexed loanId,
        address indexed payer,
        address indexed schedule,
        uint256 expiry,
        uint256 gasLimit,
        uint256 reserveTinybars
    );
    event Repaid(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 principal,
        uint256 protocolPremium,
        uint256 delegationPremium,
        uint256 earnedAdded
    );
    event Defaulted(uint256 indexed loanId, address indexed borrower, uint256 principal);
    event LossApplied(
        uint256 indexed loanId,
        address indexed node,
        address indexed child,
        uint256 edgeReduction,
        uint256 earnedBurn,
        uint256 baseBurn
    );
    event PremiumAccrued(uint256 indexed loanId, address indexed recipient, uint256 amount);
    event Claimed(address indexed recipient, address indexed receiver, uint256 amount);
    event TerminalReceiptConfirmed(uint256 indexed loanId, address indexed payer, bytes32 indexed nativeReceiptHash);

    function configureSchedule(uint64 _margin, uint256 _gasLimit, uint256 _reserve) external;
    function setPremiumTreasury(address _treasury) external;
    function scheduleConfig() external view returns (ScheduleConfig memory config_, address treasury_);
    function offer(
        address _borrower,
        uint256 _principal,
        uint64 _term,
        uint256 _interest,
        uint64 _expiresAt,
        bytes32 _applicationId
    ) external returns (uint256 offerId_);
    function offerTerms(uint256 _offerId) external view returns (Offer memory terms_);
    function fundSchedule(uint256 _offerId) external payable;
    function refundUnusedFunding(uint256 _offerId, address payable _receiver) external;
    function borrow(uint256 _offerId, uint256 _maxTotalPremium) external returns (uint256 loanId_);
    function loan(uint256 _loanId) external view returns (Loan memory loan_);
    function repay(uint256 _loanId) external;
    function finalize(uint256 _loanId) external;
    function claim(address _receiver) external returns (uint256 amount_);
    function claimable(address _recipient) external view returns (uint256 amount_);
    function confirmTerminalReceipt(uint256 _loanId, bytes32 _nativeReceiptHash) external;
}

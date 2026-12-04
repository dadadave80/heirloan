// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {FacetCut, FacetCutAction} from "@diamond/libraries/DiamondLib.sol";
import {ILatticeFactory, RecipeEntry} from "@lattice/interfaces/ILatticeFactory.sol";
import {HederaResponseCodes} from "@lattice/interfaces/external/hedera/HederaResponseCodes.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";

/// @dev Each measurement has a fresh native payer whose balance is independent of every other trial.
contract S3Payer {
    IHederaScheduleService private constant HSS = IHederaScheduleService(address(0x16b));
    uint256 private constant CALLBACK_GAS = 200_000;
    address private immutable target;
    address payable private immutable admin;
    uint256 private immutable due;
    error OnlyTarget();
    error NoCapacity();
    error BookingFailed(int64 code);
    error RefundUnavailable();

    constructor(address payable _admin, uint256 _due) payable {
        target = msg.sender;
        admin = _admin;
        due = _due;
    }

    function book() external returns (address schedule_) {
        if (msg.sender != target) revert OnlyTarget();
        // A native expiry can fall in an EVM block whose timestamp precedes that second.
        uint256 expiry = due + 8;
        if (!HSS.hasScheduleCapacity(expiry, CALLBACK_GAS)) revert NoCapacity();
        int64 code;
        (code, schedule_) =
            HSS.scheduleCall(target, expiry, CALLBACK_GAS, 0, abi.encodeCall(S3ScheduleFacet.fire, (address(this))));
        if (code != HederaResponseCodes.SUCCESS || schedule_ == address(0)) revert BookingFailed(code);
    }

    /// @notice Return unused test HBAR after checking the terminal native receipt (including failed execution).
    function refund() external {
        if (msg.sender != admin || block.timestamp <= due + 8) revert RefundUnavailable();
        (bool ok,) = admin.call{value: address(this).balance}("");
        if (!ok) revert RefundUnavailable();
    }
}

/// @custom:storage-location erc7201:heirloan.storage.S3Schedule
contract S3ScheduleFacet layout at 0x8cd6cddc0a3177a5e3c6415cc93edc9c8d0d31514a1961e1d14bb135248a6b00 {
    struct Trial {
        address schedule;
        uint64 due;
        uint64 fired;
    }

    mapping(address payer => Trial) private trials;
    address payable private immutable admin;
    event Booked(address indexed payer, address indexed schedule, uint256 due, uint256 reserveTinybars);
    event Fired(address indexed payer, address indexed schedule, uint256 due, uint256 firedAt);
    error Unauthorized();
    error InvalidReserve();
    error UnexpectedCallback();

    constructor(address payable _admin) {
        require(_admin != address(0), "missing admin");
        admin = _admin;
    }

    /// @notice Start a funded trial, or deliberately exercise the native service with a zero-balance payer.
    function start(bool _emptyTrial) external payable returns (address payer_, address schedule_) {
        if (msg.sender != admin) revert Unauthorized();
        if (_emptyTrial != (msg.value == 0)) revert InvalidReserve();
        uint64 due = uint64(block.timestamp + 60);
        S3Payer payer = new S3Payer{value: msg.value}(admin, due);
        payer_ = address(payer);
        schedule_ = payer.book();
        trials[payer_] = Trial(schedule_, due, 0);
        emit Booked(payer_, schedule_, due, msg.value);
    }

    /// @notice Anyone may settle a booked trial once due. Hedera scheduled calls can originate from the relay.
    function fire(address _payer) external {
        Trial storage trial = trials[_payer];
        if (trial.schedule == address(0) || block.timestamp < trial.due || trial.fired != 0) {
            revert UnexpectedCallback();
        }
        trial.fired = uint64(block.timestamp);
        emit Fired(_payer, trial.schedule, trial.due, block.timestamp);
    }

    function status(address _payer) external view returns (address schedule_, uint256 due_, uint256 firedAt_) {
        Trial storage trial = trials[_payer];
        return (trial.schedule, trial.due, trial.fired);
    }
}

contract S3Schedule is Script {
    function run(address payable _admin, ILatticeFactory _factory, IDiamondLoupe _s1)
        external
        returns (address diamond_)
    {
        require(block.chainid == 296, "requires Hedera testnet");
        address loupe = _s1.facetAddress(IDiamondLoupe.facets.selector);
        bytes4[] memory inspect = _s1.facetFunctionSelectors(loupe);
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = S3ScheduleFacet.start.selector;
        selectors[1] = S3ScheduleFacet.fire.selector;
        selectors[2] = S3ScheduleFacet.status.selector;
        vm.startBroadcast();
        S3ScheduleFacet facet = new S3ScheduleFacet(_admin);
        FacetCut[] memory cuts = new FacetCut[](2);
        cuts[0] = FacetCut(loupe, FacetCutAction.Add, inspect);
        cuts[1] = FacetCut(address(facet), FacetCutAction.Add, selectors);
        diamond_ =
            _factory.deployStrict(new RecipeEntry[](0), cuts, address(0), "", keccak256("Heirloan S3 native expiry"));
        vm.stopBroadcast();
        require(IDiamondLoupe(diamond_).facetAddress(selectors[0]) == address(facet), "incorrect schedule facet");
    }
}

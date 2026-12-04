// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {LatticeFactory} from "@lattice/LatticeFactory.sol";
import {LatticeRegistry} from "@lattice/LatticeRegistry.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";
import {S1Diamond} from "../spikes/S1Diamond.s.sol";
import {S3Payer, S3Schedule, S3ScheduleFacet} from "../spikes/S3Schedule.s.sol";

contract S3ScheduleTest is Test {
    address private constant HSS = address(0x16b);
    address private constant SCHEDULE = address(0xABC);
    S3ScheduleFacet private probe;

    receive() external payable {}

    function setUp() public {
        vm.chainId(296);
        IDiamondLoupe s1 = IDiamondLoupe(new S1Diamond().run(address(this)));
        LatticeFactory factory = new LatticeFactory(new LatticeRegistry(address(this)), address(0), address(0));
        probe = S3ScheduleFacet(new S3Schedule().run(payable(address(this)), factory, s1));
    }

    function mockBooking(address _schedule, int64 _code) private {
        vm.mockCall(
            HSS,
            abi.encodeCall(IHederaScheduleService.hasScheduleCapacity, (block.timestamp + 60, 200_000)),
            abi.encode(true)
        );
        address payer = vm.computeCreateAddress(address(probe), vm.getNonce(address(probe)));
        bytes memory booking = abi.encodeCall(
            IHederaScheduleService.scheduleCall,
            (address(probe), block.timestamp + 60, 200_000, 0, abi.encodeCall(probe.fire, (payer)))
        );
        vm.mockCall(HSS, booking, abi.encode(_code, _schedule));
        vm.expectCall(HSS, booking);
    }

    function testFundedScheduleRequiresBookedTrialDueAndSingleUse() public {
        mockBooking(SCHEDULE, 22);
        (address payer, address schedule) = probe.start{value: 1e8}(false);
        assertEq(schedule, SCHEDULE);
        assertEq(payer.balance, 1e8);
        (, uint256 due, uint256 fired) = probe.status(payer);
        assertEq(due, block.timestamp + 60);
        assertEq(fired, 0);
        vm.startPrank(payer);
        vm.expectRevert(S3ScheduleFacet.UnexpectedCallback.selector);
        probe.fire(payer);
        vm.stopPrank();
        vm.warp(due);
        vm.expectRevert(S3ScheduleFacet.UnexpectedCallback.selector);
        probe.fire(address(123));
        vm.startPrank(address(0xBEEF));
        probe.fire(payer);
        vm.expectRevert(S3ScheduleFacet.UnexpectedCallback.selector);
        probe.fire(payer);
        vm.stopPrank();
        (,, fired) = probe.status(payer);
        assertEq(fired, due);
        vm.warp(due + 1);
        S3Payer(payer).refund();
        assertEq(payer.balance, 0);
    }

    function testOnlyAdminCreatesTrialsAndOnlyDiamondCanUsePayer() public {
        vm.prank(address(7));
        vm.expectRevert(S3ScheduleFacet.Unauthorized.selector);
        probe.start(true);
        vm.expectRevert(S3ScheduleFacet.InvalidReserve.selector);
        probe.start(false);
        mockBooking(SCHEDULE, 22);
        (address payer,) = probe.start(true);
        assertEq(payer.balance, 0);
        vm.expectRevert(S3Payer.OnlyTarget.selector);
        S3Payer(payer).book();
    }

    function testRejectedBookingReturnsReserve() public {
        mockBooking(address(0), 1);
        uint256 beforeBalance = address(this).balance;
        vm.expectRevert(abi.encodeWithSelector(S3Payer.BookingFailed.selector, int64(1)));
        probe.start{value: 1e8}(false);
        assertEq(address(this).balance, beforeBalance);
    }

    function testUnavailableSecondRejected() public {
        vm.mockCall(
            HSS,
            abi.encodeCall(IHederaScheduleService.hasScheduleCapacity, (block.timestamp + 60, 200_000)),
            abi.encode(false)
        );
        vm.expectRevert(S3Payer.NoCapacity.selector);
        probe.start(true);
    }
}

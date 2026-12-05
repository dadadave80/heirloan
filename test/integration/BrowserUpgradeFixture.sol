// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

contract BrowserUpgradeFixture {
    bytes32 private constant PROBE_STORAGE = keccak256("heirloan.browser.upgrade.probe");
    uint256 private immutable offset;

    constructor(uint256 _offset) {
        offset = _offset;
    }

    function initializeProbe(uint256 _value) external {
        bytes32 slot = PROBE_STORAGE;
        assembly ("memory-safe") {
            sstore(slot, _value)
        }
    }

    function probeValue() external view returns (uint256 value_) {
        bytes32 slot = PROBE_STORAGE;
        assembly ("memory-safe") {
            value_ := sload(slot)
        }
        value_ += offset;
    }
}

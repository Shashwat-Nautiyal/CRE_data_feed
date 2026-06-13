// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import {IERC165} from "./IERC165.sol";

/// @title IReceiver - receives keystone reports
/// @notice Implementations must support the IReceiver interface through ERC165.
/// @dev This is the standardized entry point that the Chainlink `KeystoneForwarder`
///      calls to deliver a CRE workflow report.
interface IReceiver is IERC165 {
    /// @notice Handles incoming keystone reports.
    /// @dev If this function call reverts, it can be retried with a higher gas
    ///      limit. The receiver is responsible for discarding stale reports.
    /// @param metadata Report's metadata (workflow id, name and owner, packed).
    /// @param report Workflow report payload (ABI-encoded application data).
    function onReport(bytes calldata metadata, bytes calldata report) external;
}

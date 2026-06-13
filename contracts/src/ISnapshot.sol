// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @title ISnapshot
/// @notice Interface for a contract that stores token price snapshots produced by a
///         Chainlink CRE workflow. Defines the `Record` struct (exactly as required by
///         the assignment) and the `snapshot` function signature used to read records.
interface ISnapshot {
    struct Record {
        string token;
        uint256 price;
        uint256 blockNumber;
        uint256 timestamp;
    }

    /// @notice Returns the most recent snapshot stored for `token`.
    /// @param token The token symbol, e.g. "ETH".
    /// @return The latest `Record` recorded for `token`.
    function snapshot(string calldata token) external view returns (Record memory);
}

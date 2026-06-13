// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import {ReceiverTemplate} from "./ReceiverTemplate.sol";
import {ISnapshot} from "./ISnapshot.sol";

/// @title SnapshotConsumer
/// @notice Receives token price snapshots from a Chainlink CRE workflow and stores them
///         on-chain. The workflow reads a Chainlink Data Feed (EVM Read) and writes a
///         signed report here through the Chainlink Forwarder (EVM Write).
/// @dev Inherits `ReceiverTemplate`, which enforces the forwarder check: only the
///      configured Chainlink Forwarder may invoke `onReport`. Implements `ISnapshot`,
///      exposing the required `Record` struct and `snapshot` function signature.
contract SnapshotConsumer is ReceiverTemplate, ISnapshot {
    /// @notice Latest record per token symbol.
    mapping(string => Record) private s_records;
    /// @notice Total number of snapshots ever stored.
    uint256 public recordCount;
    /// @notice The token symbol from the most recent snapshot of any token.
    string public lastToken;

    event SnapshotRecorded(
        string indexed tokenIndexed, string token, uint256 price, uint256 blockNumber, uint256 timestamp
    );

    /// @param forwarderAddress Chainlink Forwarder address. Use the MockForwarder for
    ///        `cre workflow simulate`, and the KeystoneForwarder for deployed workflows.
    constructor(address forwarderAddress) ReceiverTemplate(forwarderAddress) {}

    /// @inheritdoc ReceiverTemplate
    /// @dev Decodes the report into a `Record` and stores it. Called by `onReport`
    ///      only after the forwarder (and any configured identity) checks pass.
    function _processReport(bytes calldata report) internal override {
        Record memory record = abi.decode(report, (Record));

        s_records[record.token] = record;
        lastToken = record.token;
        recordCount++;

        emit SnapshotRecorded(record.token, record.token, record.price, record.blockNumber, record.timestamp);
    }

    /// @inheritdoc ISnapshot
    function snapshot(string calldata token) external view override returns (Record memory) {
        return s_records[token];
    }

    /// @notice Convenience getter for the most recently recorded snapshot (any token).
    function latestSnapshot() external view returns (Record memory) {
        return s_records[lastToken];
    }
}

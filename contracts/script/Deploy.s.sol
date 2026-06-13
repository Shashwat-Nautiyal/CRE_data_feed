// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import {Script, console2} from "forge-std/Script.sol";
import {SnapshotConsumer} from "../src/SnapshotConsumer.sol";

/// @title Deploy
/// @notice Deploys `SnapshotConsumer` to Ethereum Sepolia with the forwarder address
///         used by your CRE environment.
/// @dev Required env vars:
///        PRIVATE_KEY        - deployer key (also becomes the contract owner)
///        FORWARDER_ADDRESS  - Chainlink Forwarder address.
///                             Simulation (MockForwarder, Sepolia): 0x15fC6ae953E024d975e77382eEeC56A9101f9F88
///                             Production (KeystoneForwarder, Sepolia): 0xF8344CFd5c43616a4366C34E3EEE75af79a74482
///                             Always confirm the value printed by `cre workflow simulate`.
contract Deploy is Script {
    function run() external returns (SnapshotConsumer consumer) {
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        address forwarder = vm.envAddress("FORWARDER_ADDRESS");

        vm.startBroadcast(deployerKey);
        consumer = new SnapshotConsumer(forwarder);
        vm.stopBroadcast();

        console2.log("SnapshotConsumer deployed at:", address(consumer));
        console2.log("Configured forwarder:", forwarder);
        console2.log("Owner:", consumer.owner());
    }
}

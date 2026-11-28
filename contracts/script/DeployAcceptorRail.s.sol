// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ERC8183} from "../src/ERC8183.sol";
import {FlatVerdictFeeHook} from "../src/FlatVerdictFeeHook.sol";

/// @title DeployAcceptorRail (ours)
/// @notice Deploys the reused ERC-8183 kernel with a 1% platform fee and no
///         percentage judge fee, plus FlatVerdictFeeHook, which pays the judge the
///         same flat fee on approve and on reject.
/// @dev Env: TREASURY, PAYMENT_TOKEN, FLAT_FEE (token units, default 0.15e6),
///      MIN_BUDGET (token units, default 1e6), PLATFORM_FEE_BP (default 100).
contract DeployAcceptorRail is Script {
    function run() external {
        address treasury = vm.envAddress("TREASURY");
        address token = vm.envAddress("PAYMENT_TOKEN");
        uint256 platformFeeBp = vm.envOr("PLATFORM_FEE_BP", uint256(100));
        uint256 flatFee = vm.envOr("FLAT_FEE", uint256(150_000));
        uint256 minBudget = vm.envOr("MIN_BUDGET", uint256(1_000_000));

        vm.startBroadcast();
        ERC8183 core = new ERC8183(platformFeeBp, 0, treasury, msg.sender);
        core.setPaymentTokenAllowed(token, true);
        FlatVerdictFeeHook hook = new FlatVerdictFeeHook(address(core), token, flatFee, minBudget);
        core.setHookWhitelist(address(hook), true);
        vm.stopBroadcast();

        console.log("ERC8183 deployed at:", address(core));
        console.log("FlatVerdictFeeHook deployed at:", address(hook));
    }
}

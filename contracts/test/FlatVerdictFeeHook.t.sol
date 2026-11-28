// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC8183} from "../src/ERC8183.sol";
import {FlatVerdictFeeHook} from "../src/FlatVerdictFeeHook.sol";
import {BaseERC8183Hook} from "../src/BaseERC8183Hook.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

/// @dev Acceptor's flat verdict fee: same pay on approve and reject, refund on
///      decline or expiry, and no job under the minimum size.
contract FlatVerdictFeeHookTest is Test {
    ERC8183 core;
    FlatVerdictFeeHook hook;
    MockERC20 token;

    address owner = makeAddr("owner");
    address treasury = makeAddr("treasury");
    address client = makeAddr("client");
    address provider = makeAddr("provider");
    address evaluator = makeAddr("evaluator");

    uint256 constant FEE = 0.15e6; // $0.15 per verdict
    uint256 constant MIN = 1e6; // $1 minimum job
    uint256 constant BUDGET = 10e6;

    function setUp() public {
        token = new MockERC20("USDC", "USDC", 6);
        vm.startPrank(owner);
        core = new ERC8183(100, 0, treasury, owner); // 1% platform, 0% percentage judge fee
        hook = new FlatVerdictFeeHook(address(core), address(token), FEE, MIN);
        core.setPaymentTokenAllowed(address(token), true);
        core.setHookWhitelist(address(hook), true);
        vm.stopPrank();

        token.mint(client, 1_000e6);
        vm.startPrank(client);
        token.approve(address(core), type(uint256).max);
        token.approve(address(hook), type(uint256).max);
        vm.stopPrank();
    }

    function _job(uint256 budget) internal returns (uint256 id) {
        vm.prank(client);
        id = core.createJob(provider, evaluator, uint48(block.timestamp + 1 days), "j", address(hook), 0);
        vm.prank(provider);
        core.setBudget(id, address(token), budget, "");
    }

    function _funded() internal returns (uint256 id) {
        id = _job(BUDGET);
        vm.prank(client);
        core.fund(id, address(token), BUDGET, "");
    }

    function _submitted() internal returns (uint256 id) {
        id = _funded();
        vm.prank(provider);
        core.submit(id, keccak256("work"), "");
    }

    function test_fundHoldsFlatFee() public {
        uint256 id = _funded();
        assertEq(hook.feeHeld(id), FEE);
        assertEq(token.balanceOf(address(hook)), FEE);
    }

    function test_approveAndRejectPayTheSame() public {
        uint256 a = _submitted();
        vm.prank(evaluator);
        core.complete(a, bytes32("ok"), "");
        uint256 afterApprove = token.balanceOf(evaluator);

        uint256 r = _submitted();
        vm.prank(evaluator);
        core.reject(r, bytes32("bad"), "");
        uint256 afterReject = token.balanceOf(evaluator) - afterApprove;

        assertEq(afterApprove, FEE);
        assertEq(afterReject, FEE);
        assertEq(token.balanceOf(address(hook)), 0);
    }

    function test_rejectStillRefundsBuyerTheWholeBudget() public {
        uint256 id = _submitted();
        uint256 before = token.balanceOf(client);
        vm.prank(evaluator);
        core.reject(id, bytes32("bad"), "");
        assertEq(token.balanceOf(client) - before, BUDGET);
    }

    function test_declineBeforeWorkReturnsFeeToBuyer() public {
        uint256 id = _funded();
        uint256 before = token.balanceOf(client);
        vm.prank(evaluator);
        core.reject(id, bytes32("decline"), "");
        assertEq(token.balanceOf(evaluator), 0);
        assertEq(token.balanceOf(client) - before, BUDGET + FEE);
    }

    function test_expiryLetsBuyerReclaimFee() public {
        uint256 id = _submitted();
        vm.warp(block.timestamp + 1 days + 1 hours + 1);
        core.claimRefund(id);
        uint256 before = token.balanceOf(client);
        hook.reclaim(id);
        assertEq(token.balanceOf(client) - before, FEE);
        vm.expectRevert(FlatVerdictFeeHook.NothingHeld.selector);
        hook.reclaim(id);
    }

    function test_reclaimBeforeExpiryReverts() public {
        uint256 id = _submitted();
        vm.expectRevert(FlatVerdictFeeHook.NotExpired.selector);
        hook.reclaim(id);
    }

    function test_jobUnderMinimumCannotBeFunded() public {
        uint256 id = _job(0.5e6);
        vm.prank(client);
        vm.expectRevert();
        core.fund(id, address(token), 0.5e6, "");
        assertEq(token.balanceOf(address(hook)), 0);
    }

    function test_feeCannotBePaidTwice() public {
        uint256 id = _submitted();
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        assertEq(hook.feeHeld(id), 0);
        assertTrue(hook.verdictAfterSubmit(id));
    }

    function test_onlyKernelCanCallHook() public {
        uint256 id = _funded();
        vm.expectRevert(BaseERC8183Hook.OnlyERC8183Contract.selector);
        hook.beforeAction(id, bytes4(0), "");
    }
}

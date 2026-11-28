// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {BaseERC8183Hook} from "./BaseERC8183Hook.sol";
import {IERC8183} from "./interfaces/IERC8183.sol";

/// @title FlatVerdictFeeHook (Acceptor, ours; not part of the reused qntx kernel)
/// @notice Pays the evaluator the same flat fee whether it approves or rejects,
///         so the verdict is not bent toward approving. Use it with the kernel's
///         percentage evaluator fee set to 0.
/// @dev    Flow:
///         - fund:     the client pays `flatFee` into this hook (it must approve the
///                     hook first). Jobs under `minBudget` cannot be funded at all.
///         - complete: fee goes to the evaluator.
///         - reject after submit: fee goes to the evaluator (same as complete).
///         - reject before submit (the evaluator declines): fee goes back to the client.
///         - expiry: the kernel's claimRefund calls no hook, so anyone may call
///           `reclaim` afterwards to send the fee back to the client.
contract FlatVerdictFeeHook is BaseERC8183Hook {
    using SafeERC20 for IERC20;

    IERC20 public immutable feeToken;
    uint256 public immutable flatFee;
    uint256 public immutable minBudget;

    mapping(uint256 jobId => uint256 amount) public feeHeld;
    mapping(uint256 jobId => bool) public verdictAfterSubmit;

    event VerdictFeeHeld(uint256 indexed jobId, address indexed client, uint256 amount);
    event VerdictFeePaid(uint256 indexed jobId, address indexed evaluator, uint256 amount, bool approved);
    event VerdictFeeReturned(uint256 indexed jobId, address indexed client, uint256 amount);

    error BudgetUnderMinimum(uint256 budget, uint256 minBudget);
    error WrongFeeToken();
    error NotExpired();
    error NothingHeld();

    constructor(
        address erc8183Contract_,
        address feeToken_,
        uint256 flatFee_,
        uint256 minBudget_
    ) BaseERC8183Hook(erc8183Contract_) {
        if (feeToken_ == address(0)) revert ZeroAddress();
        feeToken = IERC20(feeToken_);
        flatFee = flatFee_;
        minBudget = minBudget_;
    }

    function _preFund(uint256 jobId, address caller, bytes memory) internal override {
        IERC8183.Job memory job = IERC8183(erc8183Contract).getJob(jobId);
        if (job.paymentToken != address(feeToken)) revert WrongFeeToken();
        if (job.budget < minBudget) revert BudgetUnderMinimum(job.budget, minBudget);
        if (flatFee == 0) return;
        feeToken.safeTransferFrom(caller, address(this), flatFee);
        feeHeld[jobId] = flatFee;
        emit VerdictFeeHeld(jobId, caller, flatFee);
    }

    function _preComplete(uint256 jobId, address caller, bytes32, bytes memory) internal override {
        _payEvaluator(jobId, caller, true);
    }

    function _preReject(uint256 jobId, address caller, bytes32, bytes memory) internal override {
        IERC8183.Job memory job = IERC8183(erc8183Contract).getJob(jobId);
        if (job.status == IERC8183.JobStatus.Submitted) {
            _payEvaluator(jobId, caller, false);
        } else {
            _returnToClient(jobId, job.client);
        }
    }

    /// @notice Return the held fee after the job expired with no verdict.
    function reclaim(uint256 jobId) external {
        IERC8183.Job memory job = IERC8183(erc8183Contract).getJob(jobId);
        if (job.status != IERC8183.JobStatus.Expired) revert NotExpired();
        if (feeHeld[jobId] == 0) revert NothingHeld();
        _returnToClient(jobId, job.client);
    }

    function _payEvaluator(uint256 jobId, address evaluator, bool approved) internal {
        uint256 amount = feeHeld[jobId];
        verdictAfterSubmit[jobId] = true;
        if (amount == 0) return;
        feeHeld[jobId] = 0;
        feeToken.safeTransfer(evaluator, amount);
        emit VerdictFeePaid(jobId, evaluator, amount, approved);
    }

    function _returnToClient(uint256 jobId, address client) internal {
        uint256 amount = feeHeld[jobId];
        if (amount == 0) return;
        feeHeld[jobId] = 0;
        feeToken.safeTransfer(client, amount);
        emit VerdictFeeReturned(jobId, client, amount);
    }
}

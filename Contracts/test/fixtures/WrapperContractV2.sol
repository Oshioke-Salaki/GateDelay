// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {WrapperContract} from "../../src/WrapperContract.sol";

/// @notice Test implementation used to verify proxy upgrades preserve wrapper state.
contract WrapperContractV2 is WrapperContract {
    function describeVersion() external pure returns (string memory) {
        return "v2";
    }

    function wrapFeeBps() external pure returns (uint256) {
        return 0;
    }
}

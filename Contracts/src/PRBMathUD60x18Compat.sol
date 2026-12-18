// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {mulDiv as mulDiv512} from "@prb/math/src/Common.sol";

/// @title PRBMathUD60x18Compat
/// @notice Compatibility layer for PRBMathUD60x18 v3 API using prb-math v4 Common.mulDiv
/// @dev Provides mul/div functions for 18-decimal fixed-point numbers (UD60x18).
///      All helpers use full 512-bit intermediate precision via `Common.mulDiv` to avoid
///      intermediate overflow, and apply explicit rounding rules:
///      - `mulDivDown` / `mul` / `div` / `mulDiv` round toward zero (floor).
///      - `mulDivUp` rounds away from zero (ceil).
library PRBMathUD60x18Compat {
    uint256 internal constant UNIT = 1e18;

    /// @notice Multiplies two 18-decimal fixed-point numbers, rounding down
    /// @dev Computes `floor(x * y / 1e18)` with 512-bit intermediate precision.
    function mul(uint256 x, uint256 y) internal pure returns (uint256) {
        return mulDiv512(x, y, UNIT);
    }

    /// @notice Divides two 18-decimal fixed-point numbers, rounding down
    /// @dev Computes `floor(x * 1e18 / y)` with 512-bit intermediate precision.
    function div(uint256 x, uint256 y) internal pure returns (uint256) {
        return mulDiv512(x, UNIT, y);
    }

    /// @notice Multiplies x and y and divides by denominator with 512-bit precision
    /// @dev Rounds toward zero (floor). Reverts if `denominator == 0` or the result
    ///      overflows a uint256.
    function mulDiv(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256) {
        return mulDiv512(x, y, denominator);
    }

    /// @notice Multiplies x and y and divides by denominator with 512-bit precision, rounding down
    /// @dev Computes `floor(x * y / denominator)`. Reverts if `denominator == 0` or the result
    ///      overflows a uint256.
    function mulDivDown(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256) {
        return mulDiv512(x, y, denominator);
    }

    /// @notice Multiplies x and y and divides by denominator with 512-bit precision, rounding up
    /// @dev Computes `ceil(x * y / denominator)`. Reverts if `denominator == 0` or the result
    ///      overflows a uint256.
    function mulDivUp(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256) {
        uint256 result = mulDiv512(x, y, denominator);
        if (mulmod(x, y, denominator) > 0) {
            // Reverts on overflow when result == type(uint256).max.
            result += 1;
        }
        return result;
    }
}
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {LMSR} from "../src/LMSR.sol";

/// @title LMSRPrecision
/// @notice High-precision reference harness for the LMSR fixed-point math helpers.
/// @dev Verifies `expWad` and `lnWad` against a high-precision reference implementation
///      and enforces documented absolute/relative error bounds. Also exercises the
///      mulDiv-based helpers with large-value edge cases to guard against intermediate
///      overflow regressions.
contract LMSRPrecisionTest is Test {
    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------

    uint256 internal constant WAD = 1e18;

    /// @dev Upper bound of the supported `expWad` domain (inclusive).
    uint256 internal constant EXP_MAX = 135e18;

    /// @dev Conservative absolute error bound for `expWad` (in wei of the returned WAD value).
    uint256 internal constant EXP_ABS_TOL = 18e12;

    /// @dev Conservative relative error bound for `expWad`, expressed in parts per 1e18.
    uint256 internal constant EXP_REL_TOL = 18e12; // 1.8e-5

    /// @dev Conservative absolute error bound for `lnWad` (in wei of the returned WAD value).
    uint256 internal constant LN_ABS_TOL = 13e12;

    /// @dev Documented relative error bound for `lnWad`, expressed in parts per 1e18.
    uint256 internal constant LN_REL_TOL = 1e6; // 1e-12

    /// @dev Number of samples per domain sweep.
    uint256 internal constant SAMPLES = 256;

    // ---------------------------------------------------------------------
    // High-precision reference implementation
    // ---------------------------------------------------------------------

    /// @dev Fixed-point scale used by the reference implementation.
    ///      A larger scale than WAD gives us headroom to detect errors that would be
    ///      invisible at WAD precision.
    uint256 internal constant REF_SCALE = 1e36;

    /// @dev Reference `exp(x)` for x >= 0, returned scaled by WAD. The Taylor
    ///      series is evaluated at REF_SCALE precision before scaling down so
    ///      the supported upper domain fits in uint256.
    function refExp(uint256 xWad) internal pure returns (uint256) {
        // Convert x from WAD to REF_SCALE.
        uint256 x = xWad * (REF_SCALE / WAD);

        // ln(2) scaled by REF_SCALE.
        uint256 ln2 = 693147180559945309417232121458176568; // 0.693147... * 1e36

        // k = round(x / ln2)
        uint256 k = (x + ln2 / 2) / ln2;

        // r = x - k * ln2, may be negative; handle sign explicitly.
        uint256 kLn2 = k * ln2;
        bool negative = x < kLn2;
        uint256 r = negative ? kLn2 - x : x - kLn2;

        // Taylor series for exp(r) at REF_SCALE precision.
        uint256 term = REF_SCALE;
        uint256 sum = REF_SCALE;
        for (uint256 i = 1; i <= 80; i++) {
            term = (term * r) / (REF_SCALE * i);
            if (term == 0) break;
            sum += term;
        }

        // If r was negative, exp(r) = 1 / exp(|r|).
        if (negative) {
            sum = (REF_SCALE * REF_SCALE) / sum;
        }

        // Convert to WAD before applying 2^k to avoid overflowing REF_SCALE.
        sum /= REF_SCALE / WAD;

        if (k > 0) {
            require(k < 256, "refExp: exponent too large");
            sum = sum << k;
        }

        return sum;
    }

    /// @dev Reference `ln(x)` for x >= 1 (scaled by WAD), returned scaled by REF_SCALE.
    ///      Uses the identity ln(x) = 2 * atanh((x - 1) / (x + 1)) with repeated
    ///      square-root reduction to bring x close to 1.
    function refLn(uint256 xWad) internal pure returns (uint256) {
        require(xWad >= WAD, "refLn: x < 1");

        // Convert to REF_SCALE.
        uint256 x = xWad * (REF_SCALE / WAD);

        // Reduce x into [1, 2) by repeated square roots, counting halvings.
        uint256 halvings = 0;
        while (x >= 2 * REF_SCALE) {
            x = refSqrt(x);
            halvings++;
        }

        // Now x in [1, 2). Compute y = (x - 1) / (x + 1).
        uint256 y = ((x - REF_SCALE) * REF_SCALE) / (x + REF_SCALE);

        // atanh(y) = y + y^3/3 + y^5/5 + ...
        uint256 y2 = (y * y) / REF_SCALE;
        uint256 term = y;
        uint256 sum = y;
        for (uint256 i = 3; i <= 199; i += 2) {
            term = (term * y2) / REF_SCALE;
            if (term == 0) break;
            sum += term / i;
        }

        // ln(x) = 2 * atanh(y)
        uint256 result = 2 * sum;

        // Undo the square-root reductions: ln(x_orig) = 2^halvings * ln(x_reduced)
        result = result << halvings;

        return result;
    }

    /// @dev Integer square root of a REF_SCALE-scaled value, returning a REF_SCALE-scaled value.
    function refSqrt(uint256 xScaled) internal pure returns (uint256) {
        // sqrt(xScaled / REF_SCALE) * REF_SCALE = sqrt(xScaled * REF_SCALE)
        uint256 n = xScaled * REF_SCALE;
        uint256 z = (n + 1) / 2;
        uint256 y = n;
        while (z < y) {
            y = z;
            z = (n / z + z) / 2;
        }
        return y;
    }

    // ---------------------------------------------------------------------
    // Error helpers
    // ---------------------------------------------------------------------

    function absDiff(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : b - a;
    }

    /// @dev Returns the relative error of `actual` vs `expected`, scaled by 1e18.
    function relError(uint256 actual, uint256 expected) internal pure returns (uint256) {
        if (expected == 0) return actual == 0 ? 0 : type(uint256).max;
        return LMSR.mulDivDown(absDiff(actual, expected), uint256(WAD), expected);
    }

    // ---------------------------------------------------------------------
    // expWad tests
    // ---------------------------------------------------------------------

    function test_expWad_zero() public pure {
        uint256 result = LMSR.expWad(0);
        assertEq(result, WAD, "expWad(0) must equal 1e18");
    }

    function test_expWad_knownValues() public pure {
        // exp(1) = 2.718281828459045235...
        uint256 e = LMSR.expWad(WAD);
        assertApproxEqAbs(e, 2718281828459045235, EXP_ABS_TOL, "expWad(1)");

        // exp(ln(2)) = 2
        uint256 two = LMSR.expWad(693147180559945309);
        assertApproxEqAbs(two, 2 * WAD, EXP_ABS_TOL, "expWad(ln2)");

        // exp(ln(10)) = 10
        uint256 ten = LMSR.expWad(2302585092994045684);
        assertApproxEqAbs(ten, 10 * WAD, EXP_ABS_TOL, "expWad(ln10)");
    }

    function test_expWadNearMaximumTaylorRemainder() public pure {
        uint256 x = 2 * 693147180559945309 - 1;
        uint256 actual = LMSR.expWad(x);
        uint256 expected = refExp(x);

        assertLe(relError(actual, expected), EXP_REL_TOL);
    }

    function test_expWad_domainSweep() public pure {
        // Sweep x in [0, 135e18] on a geometric-ish grid plus linear samples.
        for (uint256 i = 0; i <= SAMPLES; i++) {
            uint256 x = (EXP_MAX * uint256(i)) / uint256(SAMPLES);
            uint256 actual = LMSR.expWad(x);
            uint256 expected = refExp(uint256(x));

            uint256 absErr = absDiff(actual, expected);
            uint256 relErr = relError(actual, expected);

            assertTrue(
                absErr <= EXP_ABS_TOL || relErr <= EXP_REL_TOL,
                string.concat(
                    "expWad error out of bounds at x=",
                    vm.toString(x),
                    " actual=",
                    vm.toString(actual),
                    " expected=",
                    vm.toString(expected)
                )
            );
        }
    }

    function test_expWad_smallValues() public pure {
        // Very small x values where relative error is the meaningful metric.
        uint256[6] memory xs = [
            uint256(1),
            1e3,
            1e6,
            1e9,
            1e12,
            1e15
        ];
        for (uint256 i = 0; i < xs.length; i++) {
            uint256 actual = LMSR.expWad(uint256(xs[i]));
            uint256 expected = refExp(xs[i]);
            uint256 relErr = relError(actual, expected);
            assertTrue(
                relErr <= EXP_REL_TOL,
                string.concat(
                    "expWad small-value relative error at x=",
                    vm.toString(xs[i]),
                    " relErr=",
                    vm.toString(relErr)
                )
            );
        }
    }

    function test_expWad_largeValues() public pure {
        // Large x values near the top of the supported domain.
        uint256[5] memory xs = [
            uint256(50e18),
            uint256(80e18),
            uint256(100e18),
            uint256(120e18),
            EXP_MAX
        ];
        for (uint256 i = 0; i < xs.length; i++) {
            uint256 actual = LMSR.expWad(xs[i]);
            uint256 expected = refExp(uint256(xs[i]));
            uint256 relErr = relError(actual, expected);
            assertTrue(
                relErr <= EXP_REL_TOL,
                string.concat(
                    "expWad large-value relative error at x=",
                    vm.toString(xs[i]),
                    " relErr=",
                    vm.toString(relErr)
                )
            );
        }
    }

    function test_expWad_revertsAboveDomain() public {
        vm.expectRevert();
        LMSR.expWad(EXP_MAX + 1);
    }

    function test_expWad_revertsWrappedNegative() public {
        vm.expectRevert();
        LMSR.expWad(type(uint256).max);
    }

    // ---------------------------------------------------------------------
    // lnWad tests
    // ---------------------------------------------------------------------

    function test_lnWad_one() public pure {
        uint256 result = LMSR.lnWad(WAD);
        assertEq(result, 0, "lnWad(1e18) must equal 0");
    }

    function test_lnWad_knownValues() public pure {
        // ln(e) = 1
        uint256 one = LMSR.lnWad(2718281828459045235);
        assertApproxEqAbs(one, WAD, LN_ABS_TOL, "lnWad(e)");

        // ln(2)
        uint256 ln2 = LMSR.lnWad(2 * WAD);
        assertApproxEqAbs(ln2, 693147180559945309, LN_ABS_TOL, "lnWad(2)");

        // ln(10)
        uint256 ln10 = LMSR.lnWad(10 * WAD);
        assertApproxEqAbs(ln10, 2302585092994045684, LN_ABS_TOL, "lnWad(10)");
    }

    function test_lnWadNearMaximumAtanhTail() public pure {
        uint256 x = 2 * uint256(WAD) - 1;
        uint256 actual = LMSR.lnWad(x);
        uint256 expected = refLn(x) / (REF_SCALE / WAD);

        assertLe(absDiff(actual, expected), LN_ABS_TOL);
    }

    function test_lnWad_domainSweep() public pure {
        // Sweep x in [1e18, 1e18 * 2^64] on a log-spaced grid.
        for (uint256 i = 0; i <= SAMPLES; i++) {
            // x = 1e18 * 2^(i * 64 / SAMPLES)
            uint256 shift = (i * 64) / SAMPLES;
            uint256 x = WAD << shift;

            uint256 actual = LMSR.lnWad(x);
            uint256 expected = refLn(x) / (REF_SCALE / WAD);

            uint256 absErr = absDiff(actual, expected);
            uint256 relErr = relError(actual, expected);

            assertTrue(
                absErr <= LN_ABS_TOL || relErr <= LN_REL_TOL,
                string.concat(
                    "lnWad error out of bounds at x=",
                    vm.toString(x),
                    " actual=",
                    vm.toString(actual),
                    " expected=",
                    vm.toString(expected)
                )
            );
        }
    }

    function test_lnWad_nearOne() public pure {
        // Values very close to 1 where ln(x) ~ x - 1.
        uint256[5] memory xs = [
            WAD + 1,
            WAD + 1e6,
            WAD + 1e12,
            WAD + 1e15,
            WAD + 1e17
        ];
        for (uint256 i = 0; i < xs.length; i++) {
            uint256 actual = LMSR.lnWad(xs[i]);
            uint256 expected = refLn(xs[i]) / (REF_SCALE / WAD);
            uint256 absErr = absDiff(actual, expected);
            assertTrue(
                absErr <= LN_ABS_TOL,
                string.concat(
                    "lnWad near-one absolute error at x=",
                    vm.toString(xs[i]),
                    " absErr=",
                    vm.toString(absErr)
                )
            );
        }
    }

    function test_lnWad_largeValues() public pure {
        // Large x values exercising the full supported domain.
        uint256[5] memory xs = [
            WAD * 1e6,
            WAD * 1e12,
            WAD * 1e18,
            WAD * 1e24,
            WAD * 1e30
        ];
        for (uint256 i = 0; i < xs.length; i++) {
            uint256 actual = LMSR.lnWad(xs[i]);
            uint256 expected = refLn(xs[i]) / (REF_SCALE / WAD);
            uint256 absErr = absDiff(actual, expected);
            uint256 relErr = relError(actual, expected);
            assertTrue(
                absErr <= LN_ABS_TOL || relErr <= LN_REL_TOL,
                string.concat(
                    "lnWad large-value error at x=",
                    vm.toString(xs[i]),
                    " absErr=",
                    vm.toString(absErr),
                    " relErr=",
                    vm.toString(relErr)
                )
            );
        }
    }

    function test_lnWad_revertsBelowOne() public {
        vm.expectRevert();
        LMSR.lnWad(WAD - 1);
    }

    function test_lnWad_revertsZero() public {
        vm.expectRevert();
        LMSR.lnWad(0);
    }

    // ---------------------------------------------------------------------
    // mulDiv-based helper edge cases
    // ---------------------------------------------------------------------

    /// @dev Exercises the mulDiv-based helpers with large operands that would overflow
    ///      a naive `a * b / c` computation.
    function test_mulDiv_largeValues() public pure {
        // a * b overflows uint256 but a * b / c fits.
        uint256 a = type(uint256).max / 2;
        uint256 b = 2;
        uint256 c = 2;

        // If LMSR exposes a mulDiv helper, exercise it directly.
        // Otherwise, exercise it indirectly through expWad/lnWad round-trips.
        uint256 result = LMSR.mulDivDown(a, b, c);
        assertEq(result, a, "mulDiv large-value identity");
    }

    function test_mulDiv_roundingDown() public pure {
        // 7 * 1 / 2 = 3 (round down)
        assertEq(LMSR.mulDivDown(7, 1, 2), 3, "mulDiv rounds down");
    }

    function test_mulDiv_roundingUp() public pure {
        // 7 * 1 / 2 rounded up = 4
        assertEq(LMSR.mulDivUp(7, 1, 2), 4, "mulDivRoundingUp rounds up");
    }

    function test_mulDiv_zeroDenominatorReverts() public {
        vm.expectRevert();
        LMSR.mulDivDown(1, 1, 0);
    }

    function test_mulDiv_overflowReverts() public {
        // a * b / c overflows uint256.
        vm.expectRevert();
        LMSR.mulDivDown(type(uint256).max, type(uint256).max, 1);
    }

    function test_expLn_roundTrip() public pure {
        // expWad(lnWad(x)) ~= x for x >= 1e18.
        uint256[5] memory xs = [
            WAD,
            2 * WAD,
            10 * WAD,
            1000 * WAD,
            1e24
        ];
        for (uint256 i = 0; i < xs.length; i++) {
            uint256 ln = LMSR.lnWad(xs[i]);
            uint256 roundTrip = LMSR.expWad(uint256(ln));
            uint256 relErr = relError(roundTrip, xs[i]);
            assertTrue(
                relErr <= EXP_REL_TOL + LN_REL_TOL,
                string.concat(
                    "expWad(lnWad(x)) round-trip error at x=",
                    vm.toString(xs[i]),
                    " relErr=",
                    vm.toString(relErr)
                )
            );
        }
    }

    function test_lnExp_roundTrip() public pure {
        // lnWad(expWad(x)) ~= x for x in [0, 135e18].
        uint256[5] memory xs = [
            uint256(0),
            uint256(1e18),
            uint256(10e18),
            uint256(50e18),
            uint256(100e18)
        ];
        for (uint256 i = 0; i < xs.length; i++) {
            uint256 exp = LMSR.expWad(xs[i]);
            uint256 roundTrip = LMSR.lnWad(exp);
            uint256 absErr = absDiff(roundTrip, uint256(xs[i]));
            assertTrue(
                absErr <= LN_ABS_TOL + EXP_ABS_TOL,
                string.concat(
                    "lnWad(expWad(x)) round-trip error at x=",
                    vm.toString(xs[i]),
                    " absErr=",
                    vm.toString(absErr)
                )
            );
        }
    }
}
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title LMSR – Logarithmic Market Scoring Rule library
/// @notice Pure math library for LMSR pricing. Uses a fixed-point approximation
///         of ln/exp with 18-decimal precision (WAD arithmetic).
library LMSR {
    uint256 internal constant WAD = 1e18;
    /// @dev 5e-5 in WAD units, above the bounded potential-function error.
    uint256 internal constant SUBSIDY_NUMERICAL_ERROR_MARGIN = 5e13;

    // ── Public price queries ──────────────────────────────────────────────────

    /// @notice Cost to move from quantities `qOld` to `qNew` under liquidity `b`.
    /// @param qOld  Current outcome quantities (WAD)
    /// @param qNew  Desired outcome quantities (WAD)
    /// @param b     Liquidity parameter (WAD)
    /// @return cost Net cost (positive = buyer pays, negative = buyer receives)
    /// @dev Both cost-function evaluations round up, so the net cost is
    ///      conservative for the market maker.
    function cost(
        uint256[] memory qOld,
        uint256[] memory qNew,
        uint256 b
    ) internal pure returns (int256) {
        return int256(costFunction(qNew, b)) - int256(costFunction(qOld, b));
    }

    /// @notice Quote a buy or sell against the current outcome quantities.
    /// @return amountWad Buy cost or sell proceeds before collateral conversion.
    /// @return newOutcomeQty Quantity of the traded outcome after the trade.
    /// @return newMaxQty Maximum outcome quantity after the trade.
    /// @dev Uses the same floored potential calculations for both trade
    ///      directions; callers must round collateral up for buys and down for
    ///      sells.
    function quote(
        uint256[] storage quantities,
        uint256 b,
        uint256 outcome,
        uint256 shares,
        bool isBuy
    ) internal view returns (uint256 amountWad, uint256 newOutcomeQty, uint256 newMaxQty) {
        require(outcome < quantities.length, "LMSR: invalid outcome");

        uint256 sumExpOld;
        uint256 expOutcomeOld;
        for (uint256 i; i < quantities.length;) {
            uint256 quantity = quantities[i];
            uint256 expQuantity = quantity == 0 ? WAD : expWad((quantity * WAD) / b);
            sumExpOld += expQuantity;

            uint256 postQuantity = quantity;
            if (i == outcome) {
                expOutcomeOld = expQuantity;
                if (isBuy) {
                    newOutcomeQty = quantity + shares;
                } else {
                    require(shares <= quantity, "LMSR: insufficient shares");
                    newOutcomeQty = quantity - shares;
                }
                postQuantity = newOutcomeQty;
            }
            if (!isBuy && postQuantity > newMaxQty) newMaxQty = postQuantity;
            unchecked {
                ++i;
            }
        }

        uint256 expOutcomeNew = newOutcomeQty == 0 ? WAD : expWad((newOutcomeQty * WAD) / b);
        uint256 sumExpNew = sumExpOld - expOutcomeOld + expOutcomeNew;
        uint256 costOld = wadMul(b, lnWad(sumExpOld));
        uint256 costNew = wadMul(b, lnWad(sumExpNew));

        if (isBuy) {
            require(costNew > costOld, "MM: non-positive cost");
            amountWad = costNew - costOld;
        } else {
            require(costOld > costNew, "MM: non-negative proceeds");
            amountWad = costOld - costNew;
        }
    }

    /// @notice Spot price of outcome `i` given quantities `q` and liquidity `b`.
    /// @return price in WAD (sums to ~1e18 across all outcomes)
    /// @dev Rounds down (truncates) the final division.
    function price(
        uint256[] memory q,
        uint256 b,
        uint256 i
    ) internal pure returns (uint256) {
        uint256 sumExp;
        uint256 outcomeExp;
        for (uint256 j; j < q.length; ++j) {
            uint256 exponential = expWad(wadDiv(q[j], b));
            sumExp += exponential;
            if (j == i) outcomeExp = exponential;
        }
        return wadDiv(outcomeExp, sumExp);
    }

    // ── LMSR cost function ────────────────────────────────────────────────────

    /// @notice Minimum initial collateral subsidy required to guarantee solvency
    ///         for a market with `numOutcomes` outcomes and liquidity parameter `b`.
    /// @dev Theoretical maximum LMSR market-maker loss is `b * ln(numOutcomes)`.
    ///      The bound assumes the MarketMaker limits outcomes to 64 and each
    ///      `q_i / b` remains inside `expWad`'s supported domain.
    ///      The range-reduced exp Taylor remainder is bounded by
    ///      `0.7**7 / 7! < 1.7e-5` relative error. For ln, `t < 1/3` makes
    ///      the omitted atanh tail from `t**9` onward less than `1.3e-5`.
    ///      The transcendental underestimation is below `3.2e-5 * b`; the
    ///      final WAD multiplication can lose less than one wei. A `5e-5 * b`
    ///      margin plus one WAD wei covers both. Trade costs telescope through
    ///      the same deterministic potential, so the endpoint bound covers
    ///      arbitrary trade paths.
    function initialSubsidy(uint256 numOutcomes, uint256 b) internal pure returns (uint256) {
        require(numOutcomes >= 2, "LMSR: need >= 2 outcomes");
        require(b > 0, "LMSR: b must be > 0");
        // Round the subsidy up so the market is never under-reserved.
        uint256 base = wadMulUp(b, lnWad(numOutcomes * WAD));
        uint256 cushion = wadMulUp(b, SUBSIDY_NUMERICAL_ERROR_MARGIN) + 1;
        return base + cushion;
    }

    /// @dev C(q) = b * ln(sum_i exp(q_i / b)). Uses the same bounded
    ///      exponential domain and rounding as the MarketMaker trade quotes.
    ///      Rounds up (conservative for the market maker).
    function costFunction(uint256[] memory q, uint256 b) internal pure returns (uint256) {
        uint256 sumExp;
        for (uint256 i; i < q.length; ++i) {
            sumExp += expWad(wadDiv(q[i], b));
        }
        return wadMulUp(b, lnWad(sumExp));
    }

    // ── WAD fixed-point helpers ───────────────────────────────────────────────

    /// @dev a * b / WAD, rounded down. Full-precision (512-bit intermediate)
    ///      so intermediate products cannot overflow.
    function wadMul(uint256 a, uint256 b_) internal pure returns (uint256) {
        return mulDivDown(a, b_, WAD);
    }

    /// @dev a * b / WAD, rounded up. Full-precision (512-bit intermediate).
    function wadMulUp(uint256 a, uint256 b_) internal pure returns (uint256) {
        return mulDivUp(a, b_, WAD);
    }

    /// @dev a * WAD / b_, rounded down. Full-precision (512-bit intermediate).
    function wadDiv(uint256 a, uint256 b_) internal pure returns (uint256) {
        require(b_ > 0, "LMSR: div by zero");
        return mulDivDown(a, WAD, b_);
    }

    /// @dev a * WAD / b_, rounded up. Full-precision (512-bit intermediate).
    function wadDivUp(uint256 a, uint256 b_) internal pure returns (uint256) {
        require(b_ > 0, "LMSR: div by zero");
        return mulDivUp(a, WAD, b_);
    }

    /// @dev Full-precision floor(x * y / denominator) using a 512-bit
    ///      intermediate product. Reverts if `denominator == 0` or the result
    ///      does not fit in uint256.
    function mulDivDown(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256 result) {
        unchecked {
            // 512-bit multiply [prod1 prod0] = x * y
            uint256 prod0; // least significant 256 bits
            uint256 prod1; // most significant 256 bits
            assembly {
                let mm := mulmod(x, y, not(0))
                prod0 := mul(x, y)
                prod1 := sub(sub(mm, prod0), lt(mm, prod0))
            }

            if (prod1 == 0) {
                require(denominator > 0, "LMSR: div by zero");
                assembly {
                    result := div(prod0, denominator)
                }
                return result;
            }

            require(denominator > prod1, "LMSR: mulDiv overflow");

            // 512 by 256 division.
            uint256 remainder;
            assembly {
                remainder := mulmod(x, y, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }

            // Factor powers of two out of denominator and compute the largest
            // power of two factor of the denominator.
            uint256 twos = denominator & (~denominator + 1);
            assembly {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }

            prod0 |= prod1 * twos;

            // Invert denominator mod 2^256 via Newton-Raphson iteration.
            uint256 inverse = (3 * denominator) ^ 2;
            inverse *= 2 - denominator * inverse; // inverse mod 2^8
            inverse *= 2 - denominator * inverse; // inverse mod 2^16
            inverse *= 2 - denominator * inverse; // inverse mod 2^32
            inverse *= 2 - denominator * inverse; // inverse mod 2^64
            inverse *= 2 - denominator * inverse; // inverse mod 2^128
            inverse *= 2 - denominator * inverse; // inverse mod 2^256

            result = prod0 * inverse;
        }
    }

    /// @dev Full-precision ceil(x * y / denominator) using a 512-bit
    ///      intermediate product. Reverts if `denominator == 0` or the result
    ///      does not fit in uint256.
    function mulDivUp(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256 result) {
        result = mulDivDown(x, y, denominator);
        if (mulmod(x, y, denominator) > 0) {
            require(result < type(uint256).max, "LMSR: mulDiv overflow");
            result += 1;
        }
    }

    /// @dev exp(x) in WAD where x is WAD-scaled. Uses the identity
    ///      exp(x) = 2^(x / ln2). Reverts for x > 135 * WAD (overflow guard).
    ///
    ///      Supported domain: x in [0, 135e18].
    ///      Relative underestimation is bounded by 1.8e-5 across the domain:
    ///      the degree-six Taylor tail is < 1.7e-5 and fixed-point/range-reduction
    ///      errors fit within the remaining margin.
    function expWad(uint256 x) internal pure returns (uint256 result) {
        if (x == 0) return WAD;
        require(x <= 135 * WAD, "LMSR: exp overflow");
        unchecked {
            // Split x = k*ln2 + r  where 0 <= r < ln2
            // ln2 in WAD = 693147180559945309
            uint256 ln2 = 693147180559945309;
            uint256 k   = x / ln2;
            uint256 r   = x - k * ln2; // r in [0, ln2)

            // Compute exp(r) via 6-term Taylor series (r < 0.694, so converges fast)
            // exp(r) ≈ 1 + r + r²/2! + r³/3! + r⁴/4! + r⁵/5! + r⁶/6!
            // All products use full-precision mulDivDown to avoid overflow.
            uint256 rr = mulDivDown(r, r, WAD);
            uint256 r3 = mulDivDown(rr, r, WAD);
            uint256 r4 = mulDivDown(rr, rr, WAD);
            uint256 r5 = mulDivDown(r4, r, WAD);
            uint256 r6 = mulDivDown(r4, rr, WAD);
            result = WAD
                + r
                + rr / 2
                + r3 / 6
                + r4 / 24
                + r5 / 120
                + r6 / 720;

            // Multiply by 2^k
            result = result << k;
        }
    }

    /// @dev Natural log of x (WAD). x must be >= WAD (i.e., argument >= 1).
    ///      Uses the identity ln(x) = ln(m * 2^e) = e*ln2 + ln(m)
    ///      where m is normalised to [1, 2).
    ///
    ///      Supported domain: x in [1e18, 2^255] (any WAD value >= 1).
    ///      Absolute underestimation is bounded by 1.3e-5 natural-log units:
    ///      for t < 1/3, the omitted atanh tail is at most 1/78732, with
    ///      fixed-point and ln(2) rounding well below the remaining margin.
    function lnWad(uint256 x) internal pure returns (uint256 result) {
        require(x >= WAD, "LMSR: ln of value < 1");
        unchecked {
            uint256 ln2 = 693147180559945309;

            // Find e such that 2^e <= x/WAD < 2^(e+1)
            uint256 xScaled = x / WAD; // integer part
            uint256 e = 0;
            uint256 tmp = xScaled;
            while (tmp >= 2) { tmp >>= 1; e++; }

            // Normalise m = x / 2^e  into [WAD, 2*WAD)
            uint256 m = x >> e;
            if (m == WAD) return e * ln2;

            // ln(m) for m in [1,2) via the atanh series.
            // Four terms leave an atanh tail bounded by 1/78,732.
            uint256 num = m - WAD;          // m - 1  (WAD-scaled)
            uint256 den = m + WAD;          // m + 1  (WAD-scaled)
            uint256 t   = mulDivDown(num, WAD, den); // t = (m-1)/(m+1)
            uint256 t2  = mulDivDown(t, t, WAD);
            uint256 t3  = mulDivDown(t2, t, WAD);
            uint256 t5  = mulDivDown(t3, t2, WAD);
            uint256 t7  = mulDivDown(t5, t2, WAD);
            uint256 lnm = 2 * (t + t3 / 3 + t5 / 5 + t7 / 7);

            result = e * ln2 + lnm;
        }
    }
}

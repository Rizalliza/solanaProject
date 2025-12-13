// precision-simulators-and-tests.js
// CommonJS module: high-precision simulators for CPMM, CLMM, DLMM
// Uses decimal.js for exact arithmetic. Includes simple unit tests at bottom.

const Decimal = require('decimal.js');

// Configure Decimal precision high enough for Solana lamport-scale math
Decimal.set({ precision: 60, rounding: Decimal.ROUND_FLOOR });

/**
 * Utility: toDecimal - converts Number, string, BigInt to Decimal
 */
function toDecimal(v) {
    if (v === undefined || v === null) return new Decimal(0);
    if (typeof v === 'bigint') return new Decimal(v.toString());
    return new Decimal(v);
}

/**
 * CPMM simulator (high precision)
 * Inputs and reserves should be provided in smallest units (e.g., lamports, atomic units)
 * feeRate is a decimal fraction (e.g., '0.003' for 0.3%).
 * Returns object with dy (Decimal), feePaid (Decimal, in tokenIn units), executionPrice (Decimal tokenIn per tokenOut)
 */
function simulateCPMM({ xReserve, yReserve, dx, feeRate }) {
    const X = toDecimal(xReserve);
    const Y = toDecimal(yReserve);
    const DX = toDecimal(dx);
    const f = toDecimal(feeRate);

    if (DX.lte(0)) return { dy: new Decimal(0), feePaid: new Decimal(0), executionPrice: new Decimal(Infinity), midPrice: Y.eq(0) ? new Decimal(0) : X.div(Y), priceImpact: new Decimal(0) };

    const feePaid = DX.mul(f);
    const dxAfterFee = DX.minus(feePaid);
    const k = X.mul(Y);
    const xPrime = X.plus(dxAfterFee);
    if (xPrime.eq(0)) return { dy: new Decimal(0), feePaid, executionPrice: new Decimal(Infinity) };
    const yPrime = k.div(xPrime);
    const dy = Decimal.max(new Decimal(0), Y.minus(yPrime));

    // execution price tokenIn per tokenOut = dx / dy (use original DX to reflect fee paid separately in cost model)
    const executionPrice = dy.eq(0) ? new Decimal(Infinity) : DX.div(dy);
    const midPrice = Y.eq(0) ? new Decimal(0) : X.div(Y); // tokenIn per tokenOut
    const priceImpact = midPrice.eq(0) || !executionPrice.isFinite() ? new Decimal(0) : Decimal.max(0, executionPrice.minus(midPrice).div(midPrice));

    return { dy, feePaid, executionPrice, midPrice, priceImpact };
}

/**
 * CLMM simulator using exact UniswapV3 formulas on segments.
 * segments: array ordered in swap direction (for token0->token1 sells: increasing sqrtPrice)
 * each segment: { sqrtPriceLower: Decimal|string|number, sqrtPriceUpper, liquidity: Decimal }
 * sqrtPriceCurrent: current sqrt price (Decimal)
 * dx: input in token0 atomic units
 * feeRate: decimal fraction
 */
function simulateCLMM({ sqrtPriceCurrent, segments, dx, feeRate }) {
    const s0 = toDecimal(sqrtPriceCurrent);
    const f = toDecimal(feeRate);
    let remaining = toDecimal(dx);
    const feePaid = remaining.mul(f);
    remaining = remaining.minus(feePaid);
    let s = s0;
    let dyAcc = new Decimal(0);

    if (remaining.lte(0)) {
        return { dy: new Decimal(0), feePaid, executionPrice: new Decimal(Infinity), midPrice: s0.eq(0) ? new Decimal(0) : new Decimal(1).div(s0.pow(2)), priceImpact: new Decimal(0), exhausted: false };
    }

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const lower = toDecimal(seg.sqrtPriceLower);
        const upper = toDecimal(seg.sqrtPriceUpper);
        let L = toDecimal(seg.liquidity);

        // ensure we start at s (current sqrt price) within this segment
        const segLower = Decimal.max(s, lower);
        const segUpper = upper;
        if (segUpper.lte(segLower)) continue;

        // amount0 capacity to move from segLower -> segUpper
        // amount0 = L * (1/segLower - 1/segUpper)
        const amount0Cap = L.mul(Decimal.inv(segLower).minus(Decimal.inv(segUpper)));

        if (remaining.gte(amount0Cap)) {
            // consume whole segment
            // amount1 produced = L * (segUpper - segLower)
            const amount1 = L.mul(segUpper.minus(segLower));
            dyAcc = dyAcc.plus(amount1);
            remaining = remaining.minus(amount0Cap);
            s = segUpper;
        } else {
            // partial consumption within this segment; solve for t' such that remaining = L*(1/s - 1/t')
            // => 1/t' = 1/s - remaining/L
            const invTprime = Decimal.inv(segLower).minus(remaining.div(L));
            if (invTprime.lte(0)) {
                // cannot solve; mark exhausted
                return { dy: dyAcc, feePaid, executionPrice: dyAcc.eq(0) ? new Decimal(Infinity) : dx.minus(feePaid).div(dyAcc), midPrice: Decimal.inv(s0.pow(2)), priceImpact: new Decimal(0), exhausted: true };
            }
            const tPrime = Decimal.inv(invTprime);
            const amount1 = L.mul(tPrime.minus(segLower));
            dyAcc = dyAcc.plus(amount1);
            remaining = new Decimal(0);
            s = tPrime;
            break;
        }
    }

    const exhausted = remaining.gt(0);
    const dxAfterFee = toDecimal(dx).minus(feePaid);
    const executionPrice = dyAcc.eq(0) ? new Decimal(Infinity) : dxAfterFee.div(dyAcc); // tokenIn per tokenOut
    const midPrice = Decimal.inv(s0.pow(2)); // tokenIn per tokenOut
    const priceImpact = midPrice.eq(0) || !executionPrice.isFinite() ? new Decimal(0) : Decimal.max(0, executionPrice.minus(midPrice).div(midPrice));

    return { dy: dyAcc, feePaid, executionPrice, midPrice, priceImpact, exhausted };
}

/**
 * DLMM (bin-based) simulator.
 * bins: ordered by price ascending for token0->token1 sell direction.
 * each bin: { binId, liquidityX, liquidityY, price } where price is token1 per token0 (Decimal)
 */
function simulateDLMM({ bins, dx, feeRate }) {
    let remaining = toDecimal(dx);
    const f = toDecimal(feeRate);
    let feePaid = remaining.mul(f);
    remaining = remaining.minus(feePaid);
    let dyAcc = new Decimal(0);

    for (let i = 0; i < bins.length; i++) {
        if (remaining.lte(0)) break;
        const bin = bins[i];
        const liquidityX = toDecimal(bin.liquidityX);
        const price = toDecimal(bin.price);
        // if liquidityX >= remaining, we can take remaining at this bin price: produce dy = remaining * price
        const take = Decimal.min(remaining, liquidityX);
        const dyPiece = take.mul(price);
        dyAcc = dyAcc.plus(dyPiece);
        remaining = remaining.minus(take);
    }

    const exhausted = remaining.gt(0);
    const dxAfterFee = toDecimal(dx).minus(feePaid);
    const executionPrice = dyAcc.eq(0) ? new Decimal(Infinity) : dxAfterFee.div(dyAcc);
    // midPrice: approximate using active bin price or weighted average; caller should pass midPrice separately for accuracy
    const midPrice = bins.length ? Decimal.mean(...bins.map(b => toDecimal(b.price))) : new Decimal(0);
    const midPriceTokenInPerTokenOut = midPrice.eq(0) ? new Decimal(0) : Decimal.inv(midPrice);
    const priceImpact = midPriceTokenInPerTokenOut.eq(0) || !executionPrice.isFinite() ? new Decimal(0) : Decimal.max(0, executionPrice.minus(midPriceTokenInPerTokenOut).div(midPriceTokenInPerTokenOut));

    return { dy: dyAcc, feePaid, executionPrice, midPrice: midPriceTokenInPerTokenOut, priceImpact, exhausted };
}

/**
 * Cost normalizer: converts fees and lost value into tokenOut units using midPriceToken1PerToken0 (Decimal)
 * dx: original input amount (token0 units)
 * quote: simulator return object with dy (Decimal) and feePaid (Decimal in token0)
 * slippageFactor: Decimal between 0..1
 */
function computeTotalCostTokenOut({ dx, quote, midPriceToken1PerToken0, slippageFactor = new Decimal(0.5), gasLamports = new Decimal(0), lamportsToTokenOutPrice = null }) {
    const DX = toDecimal(dx);
    const dy = toDecimal(quote.dy);
    const feeInToken0 = toDecimal(quote.feePaid || 0);
    const mid = toDecimal(midPriceToken1PerToken0);

    if (mid.lte(0)) return { totalCostTokenOut: new Decimal(Infinity) };

    const idealY = DX.mul(mid);
    const feeInTokenOut = feeInToken0.mul(mid);
    const lost = Decimal.max(0, idealY.minus(dy));
    const priceImpactPenalty = lost; // already in tokenOut units
    const slippagePenalty = toDecimal(slippageFactor).mul(priceImpactPenalty);
    // gas cost convert lamports -> tokenOut (if oracle provided)
    let gasCostTokenOut = new Decimal(0);
    if (gasLamports && lamportsToTokenOutPrice) {
        gasCostTokenOut = toDecimal(gasLamports).mul(lamportsToTokenOutPrice);
    }

    const totalCostTokenOut = lost.plus(feeInTokenOut).plus(slippagePenalty).plus(gasCostTokenOut);
    return {
        totalCostTokenOut,
        breakdown: { idealY, dy, lost, feeInTokenOut, slippagePenalty, gasCostTokenOut }
    };
}

/**
 * selectBestCandidate: takes array of { candidate, quote } where candidate includes dex/type and quote is simulator output
 * returns best candidate based on totalCostTokenOut ascending
 */
function selectBestCandidate({ candidatesWithQuotes, dx, midPriceToken1PerToken0, slippageFactor = new Decimal(0.5) }) {
    const scored = candidatesWithQuotes.map(cq => {
        const res = computeTotalCostTokenOut({ dx, quote: cq.quote, midPriceToken1PerToken0, slippageFactor });
        return { candidate: cq.candidate, quote: cq.quote, cost: res.totalCostTokenOut, breakdown: res.breakdown };
    });

    scored.sort((a, b) => a.cost.comparedTo(b.cost));
    return scored[0] || null;
}

// ----------------------------
// Simple unit tests (self-contained). Run `node precision-simulators-and-tests.js` to execute.
// ----------------------------
function assertAlmostEqual(a, b, tol = '1e-12') {
    const A = toDecimal(a);
    const B = toDecimal(b);
    const diff = A.minus(B).abs();
    if (diff.gt(toDecimal(tol))) {
        console.error('Assertion failed:', A.toString(), '!=', B.toString(), 'diff=', diff.toString());
        throw new Error('Assertion failed');
    }
}

function runTests() {
    console.log('Running precision simulator tests...');

    // 1) CPMM: simple symmetric reserves, no fee -> dx small
    const cpmm = simulateCPMM({ xReserve: '1000000000000', yReserve: '1000000000000', dx: '1000000000', feeRate: '0' });
    // For symmetric reserves and small dx, price impact small; dy should be approx dx (since reserves equal) ???
    // Check invariant: (x+dx')*(y-dy) = k
    const X = new Decimal('1000000000000');
    const Y = new Decimal('1000000000000');
    const DX = new Decimal('1000000000');
    const k = X.mul(Y);
    const xPrime = X.plus(DX);
    const yPrime = k.div(xPrime);
    const expectedDy = Y.minus(yPrime);
    assertAlmostEqual(cpmm.dy, expectedDy, '1e-10');

    // 2) CPMM with fee 0.3%
    const cpmmFee = simulateCPMM({ xReserve: '500000000000', yReserve: '2000000000000', dx: '1000000000', feeRate: '0.003' });
    // ensure feePaid equals dx * 0.003
    assertAlmostEqual(cpmmFee.feePaid, new Decimal('1000000000').mul('0.003'));

    // 3) CLMM simple single segment: L such that amount0 cap matches dx
    // choose s=1, t=2, L=1000
    const seg = { sqrtPriceLower: '1', sqrtPriceUpper: '2', liquidity: '1000' };
    // amount0 cap = L*(1/1 - 1/2) = 1000*(0.5)=500
    const clmm = simulateCLMM({ sqrtPriceCurrent: '1', segments: [seg], dx: '500', feeRate: '0' });
    // amount1 = L*(t-s) = 1000*(1)=1000
    assertAlmostEqual(clmm.dy, new Decimal('1000'));

    // partial consumption test: dx=250 -> partial t' solves remaining = L*(1/s - 1/t') => 250=1000*(1 - 1/t') => 1/t' = 1 - 0.25 = 0.75 => t' = 1.333...
    const clmmPartial = simulateCLMM({ sqrtPriceCurrent: '1', segments: [seg], dx: '250', feeRate: '0' });
    // expected dy = L*(t' - s) = 1000*(1.3333333333 - 1) = 333.3333333
    assertAlmostEqual(clmmPartial.dy, new Decimal('1000').mul(new Decimal('4').div(3).minus(1)), '1e-9');

    // 4) DLMM simple bins
    const bins = [{ binId: 0, liquidityX: '100', liquidityY: '0', price: '2' }, { binId: 1, liquidityX: '200', liquidityY: '0', price: '3' }];
    const dlmm = simulateDLMM({ bins, dx: '150', feeRate: '0' });
    // should take 100 at price 2 -> 200, remaining 50 at price 3 -> 150 => total 350
    assertAlmostEqual(dlmm.dy, new Decimal('350'));

    // 5) cost normalization: simple case
    const quote = { dy: new Decimal('950'), feePaid: new Decimal('10') };
    // dx=1000, midPriceToken1PerToken0 = 1 (1:1)
    const cost = computeTotalCostTokenOut({ dx: '1000', quote, midPriceToken1PerToken0: '1', slippageFactor: new Decimal(0.5) });
    // idealY = 1000, lost = 50, feeInTokenOut = 10, slippage = 0.5*50=25 -> totalCost = 50+10+25=85
    assertAlmostEqual(cost.totalCostTokenOut, new Decimal('85'));

    console.log('All tests passed.');
}

// If the script is executed directly, run tests
if (require.main === module) {
    try {
        runTests();
    } catch (e) {
        console.error('Tests failed:', e);
        process.exit(1);
    }
}

module.exports = {
    simulateCPMM,
    simulateCLMM,
    simulateDLMM,
    computeTotalCostTokenOut,
    selectBestCandidate,
    toDecimal
};

// =========================
//  processor.js (FINAL FIXED)
//  SINGLE SOURCE OF TRUTH
// =========================
const Decimal = require("decimal.js");

// Helper: Convert any value to Decimal
function toDecimal(value) {
    if (value instanceof Decimal) return value;
    return new Decimal(value || 0);
}

// processor.js
// Clean, single-source CLMM + DLMM + CPMM simulation engine
// - Use this file to replace the multiple broken/duplicated simulators in your existing processor.js
// - Assumes `./utils/decimals` exports { Decimal, toDecimal }

/**
 * Utility: normalize amounts across decimals
 * If pool specifies baseDecimals / quoteDecimals, convert atomic amounts to human units.
 * If amounts are already human (user choice), pass omitDecimals=true to skip scaling.
 */
function normalizeAmount(amount, decimals = 0, omitDecimals = false) {
    const a = toDecimal(amount || 0);
    if (omitDecimals) return a;
    return a.div(new Decimal(10).pow(decimals));
}

function denormalizeAmount(amount, decimals = 0, omitDecimals = false) {
    const a = toDecimal(amount || 0);
    if (omitDecimals) return a;
    return a.mul(new Decimal(10).pow(decimals));
}

/**
 * CPMM simulator (constant product) for reference and fallback.
 * Accepts xReserve, yReserve, dx (all in same normalized units).
 * feeRate is decimal (e.g., 0.003 for 0.3%).
 */
function simulateCPMM({ xReserve, yReserve, dx, feeRate = 0 }) {
    const x0 = toDecimal(xReserve || 0);
    const y0 = toDecimal(yReserve || 0);
    const DX = toDecimal(dx || 0);
    const f = toDecimal(feeRate || 0);

    const feePaid = DX.mul(f);
    const dxAfter = DX.minus(feePaid);

    if (x0.lte(0) || y0.lte(0) || dxAfter.lte(0)) {
        return {
            dy: new Decimal(0),
            feePaid,
            executionPrice: new Decimal(0),
            midPrice: x0.gt(0) ? y0.div(x0) : new Decimal(0),
            priceImpact: new Decimal(0),
            exhausted: true
        };
    }

    const k = x0.mul(y0);
    const x1 = x0.plus(dxAfter);
    const y1 = k.div(x1);
    const dy = y0.minus(y1);
    const execPrice = dxAfter.gt(0) ? dy.div(dxAfter) : new Decimal(0);
    const midPrice = y0.div(x0);
    const priceImpact = midPrice.gt(0) && execPrice.gt(0) ? midPrice.minus(execPrice).abs().div(midPrice) : new Decimal(0);

    return { dy, feePaid, executionPrice: execPrice, midPrice, priceImpact, exhausted: false };
}

/**
 * CLMM segment generator (sqrtPrice segments).
 * Accepts pool object and returns array of segments:
 * [{ sqrtPriceLower, sqrtPriceUpper, liquidity }]
 *
 * If pool.clmm.segments exist, they are normalized. Otherwise a 3-segment fallback is created.
 */
function _generateCLMMSegments(pool) {
    // prefer explicit sqrtPrice fields if present
    // Accept either: seg.sqrtPriceLower / seg.sqrtPriceUpper OR seg.lower/seg.upper which might be price -> convert to sqrt if necessary
    // All outputs are Decimal sqrtPrice values (not raw price)
    const segs = [];

    if (pool && pool.clmm && Array.isArray(pool.clmm.segments) && pool.clmm.segments.length) {
        for (const seg of pool.clmm.segments) {
            let lower = toDecimal(seg.sqrtPriceLower ?? seg.lower ?? 0);
            let upper = toDecimal(seg.sqrtPriceUpper ?? seg.upper ?? 0);
            // Heuristic: if numbers look like prices (>> 100) convert to sqrt
            if (lower.gt(100) || upper.gt(100)) {
                // treat as price, convert to sqrt
                lower = lower.sqrt();
                upper = upper.sqrt();
            }
            if (upper.gt(lower)) {
                segs.push({
                    sqrtPriceLower: lower,
                    sqrtPriceUpper: upper,
                    liquidity: toDecimal(seg.liquidity ?? seg.liquidityNet ?? seg.L ?? 0)
                });
            }
        }
        if (segs.length) {
            return segs.sort((a, b) => a.sqrtPriceLower.comparedTo(b.sqrtPriceLower));
        }
    }

    // Fallback: create 3 segments around current price
    // Determine current sqrt price sCurrent
    let sCurrent = toDecimal(pool.sqrtPriceCurrent || pool.sqrtPrice || 0);
    if (sCurrent.lte(0)) {
        const mid = toDecimal(pool.midPrice || pool.currentPrice || pool.price || 0);
        sCurrent = mid.gt(0) ? mid.sqrt() : new Decimal(1);
    }

    // Estimate liquidity: try xReserve * sCurrent (approx L ≈ x * sqrtP)
    const xReserve = toDecimal(pool.xReserve || pool.reserveA || pool.baseReserve || pool.baseLiquidity || 0);
    let liquidityEstimate = xReserve.times(sCurrent);
    if (liquidityEstimate.lte(0)) {
        liquidityEstimate = toDecimal(pool.liquidity || pool.estimatedLiquidity || new Decimal(100000));
    }
    const Lthird = liquidityEstimate.div(3).abs().gt(0) ? liquidityEstimate.div(3) : new Decimal(100000);

    segs.push({ sqrtPriceLower: sCurrent.mul(0.95), sqrtPriceUpper: sCurrent, liquidity: Lthird });
    segs.push({ sqrtPriceLower: sCurrent, sqrtPriceUpper: sCurrent.mul(1.05), liquidity: Lthird });
    segs.push({ sqrtPriceLower: sCurrent.mul(1.05), sqrtPriceUpper: sCurrent.mul(1.1), liquidity: Lthird });

    return segs;
}

/**
 * Core CLMM math engine. This is the canonical correct implementation.
 *
 * Input:
 *  - pool: optional (for midPrice, sqrtPriceCurrent fallback)
 *  - dxInput: input amount in base token units (Decimal|string|number)
 *  - segmentsInput: array of { sqrtPriceLower, sqrtPriceUpper, liquidity } (Decimal/string/number)
 *  - feeRate decimal
 *
 * Returns:
 *  { dy, feePaid, execPrice, midPrice, priceImpact, exhausted }
 *
 * Notes:
 *  - All arithmetic uses Decimal (high precision).
 *  - segmentsInput must be in sqrtPrice terms; _generateCLMMSegments can produce them.
 */
async function _simulateCLMMMath({ pool = {}, dxInput, segmentsInput = [], feeRate = 0 }) {
    const DX = toDecimal(dxInput || 0);
    const f = toDecimal(feeRate || 0);

    if (DX.lte(0)) {
        return {
            dy: new Decimal(0),
            feePaid: new Decimal(0),
            execPrice: new Decimal(0),
            midPrice: new Decimal(0),
            priceImpact: new Decimal(0),
            exhausted: true
        };
    }

    const feePaid = DX.mul(f);
    let remaining = DX.minus(feePaid);
    let dyAcc = new Decimal(0);

    // Normalize segments
    const segs = (segmentsInput && segmentsInput.length) ? segmentsInput.map(s => ({
        sqrtPriceLower: toDecimal(s.sqrtPriceLower),
        sqrtPriceUpper: toDecimal(s.sqrtPriceUpper),
        liquidity: toDecimal(s.liquidity)
    })).sort((a, b) => a.sqrtPriceLower.comparedTo(b.sqrtPriceLower)) : [];

    // Determine initial current sqrt price s
    let s = toDecimal(pool.sqrtPriceCurrent || pool.sqrtPrice || 0);
    if (s.lte(0)) {
        const mid = toDecimal(pool.midPrice || pool.currentPrice || pool.price || 0);
        s = mid.gt(0) ? mid.sqrt() : new Decimal(1);
    }

    // If no segments provided, try to generate
    const segments = (segs.length > 0) ? segs : _generateCLMMSegments(pool);

    // Walk segments consuming remaining token0 to produce token1
    for (let i = 0; i < segments.length; i++) {
        if (remaining.lte(0)) break;
        const seg = segments[i];

        // If current sqrt price is below segment lower, move s to seg.lower
        if (s.lt(seg.sqrtPriceLower)) {
            s = seg.sqrtPriceLower;
        }
        // If already past upper, skip
        if (s.gte(seg.sqrtPriceUpper)) {
            continue;
        }

        const lower = s;
        const upper = seg.sqrtPriceUpper;
        const L = seg.liquidity;

        // capacity of token0 to move from lower -> upper: Δx = L * (1/lower - 1/upper)
        const invLower = new Decimal(1).div(lower);
        const invUpper = new Decimal(1).div(upper);
        const amount0Cap = L.mul(invLower.minus(invUpper));

        if (amount0Cap.lte(0)) {
            // numeric safeguard
            continue;
        }

        if (remaining.gte(amount0Cap)) {
            // consume entire segment
            const amount1Produced = L.mul(upper.minus(lower));
            dyAcc = dyAcc.plus(amount1Produced);
            remaining = remaining.minus(amount0Cap);
            s = upper;
            continue;
        } else {
            // partial consumption: solve remaining = L * (1/s - 1/s_target)
            const invTarget = new Decimal(1).div(lower).minus(remaining.div(L));
            if (invTarget.lte(0)) {
                // cannot solve; mark exhausted
                const dxAfterFee = DX.minus(feePaid);
                const execPrice = dxAfterFee.gt(0) ? dyAcc.div(dxAfterFee) : new Decimal(0);
                const midPrice = s.pow(2);
                const priceImpact = midPrice.gt(0) && execPrice.gt(0) ? midPrice.minus(execPrice).abs().div(midPrice) : new Decimal(0);
                return { dy: dyAcc, feePaid, execPrice, midPrice, priceImpact, exhausted: true };
            }
            const sTarget = new Decimal(1).div(invTarget);
            const amount1Produced = L.mul(sTarget.minus(lower));
            dyAcc = dyAcc.plus(amount1Produced);
            remaining = new Decimal(0);
            s = sTarget;
            break;
        }
    }

    const dxAfterFee = DX.minus(feePaid);
    const execPrice = dxAfterFee.gt(0) ? dyAcc.div(dxAfterFee) : new Decimal(0);
    const midPrice = s.pow(2);
    const priceImpact = midPrice.gt(0) && execPrice.gt(0) ? midPrice.minus(execPrice).abs().div(midPrice) : new Decimal(0);
    const exhausted = remaining.gt(0);

    return { dy: dyAcc, feePaid, execPrice, midPrice, priceImpact, exhausted };
}

/**
 * Wrapper: simulateCLMM
 * Accepts pool object (may include clmm.segments, sqrtPriceCurrent, reserves, decimals, etc.)
 * dx: input amount in base token *human units* by default. If pool provides atomic units and baseDecimals, the wrapper will normalize automatically.
 *
 * Options:
 *  - omitDenorm: set to true if dx already normalized to human units and pool reserves already normalized.
 */
async function simulateCLMM({ pool = {}, dx = 0, feeRate = 0, omitDenorm = false }) {
    // Normalize inputs according to decimals if present
    const baseDecimals = pool.baseDecimals !== undefined ? pool.baseDecimals : (pool.baseToken && pool.baseToken.decimals) || 0;
    const quoteDecimals = pool.quoteDecimals !== undefined ? pool.quoteDecimals : (pool.quoteToken && pool.quoteToken.decimals) || 0;

    // convert atomic to human units if decimals present (default behavior)
    const dxNorm = omitDenorm ? toDecimal(dx) : normalizeAmount(dx, baseDecimals, false);

    // Prepare segments: if pool.clmm.segments present and decimals included, ensure we convert numeric strings to Decimal
    const segments = (pool.clmm && Array.isArray(pool.clmm.segments)) ? pool.clmm.segments.map(s => ({
        sqrtPriceLower: toDecimal(s.sqrtPriceLower ?? s.lower ?? s.priceLower ?? 0),
        sqrtPriceUpper: toDecimal(s.sqrtPriceUpper ?? s.upper ?? s.priceUpper ?? 0),
        liquidity: toDecimal(s.liquidity ?? s.L ?? s.liquidityNet ?? 0)
    })) : _generateCLMMSegments(pool);

    // Call core CLMM engine
    const res = await _simulateCLMMMath({ pool, dxInput: dxNorm, segmentsInput: segments, feeRate });

    // Execution price and midPrice returned in terms of quote per base (human units)
    // If user expects atomic units, caller should denormalize outside.
    return {
        dy: res.dy, // human units quote token
        feePaid: res.feePaid, // human units base token
        executionPrice: res.execPrice || res.executionPrice,
        midPrice: res.midPrice,
        priceImpact: res.priceImpact,
        exhausted: res.exhausted
    };
}

/**
 * DLMM bin-walk simulator.
 * Inputs:
 *  - bins: array of { price, liquidityX } where price is quote per base (human units)
 *  - dx: input amount in base human units
 *  - feeRate: decimal
 *
 * Returns similar structure to CLMM output.
 */
async function simulateDLMM({ pool = {}, bins = [], dx = 0, feeRate = 0, omitDenorm = false }) {
    // normalize dx according to base decimals unless omitDenorm
    const baseDecimals = pool.baseDecimals !== undefined ? pool.baseDecimals : (pool.baseToken && pool.baseToken.decimals) || 0;
    const dxNorm = omitDenorm ? toDecimal(dx) : normalizeAmount(dx, baseDecimals, false);

    const f = toDecimal(feeRate || 0);
    const feePaid = dxNorm.mul(f);
    let remaining = dxNorm.minus(feePaid);
    let dyAcc = new Decimal(0);

    // Normalize bins into Decimal and sort ascending by price
    const b = (bins || []).map(bin => ({
        price: toDecimal(bin.price),
        liquidityX: toDecimal(bin.liquidityX ?? bin.liquidity ?? 0)
    })).sort((a, b) => a.price.comparedTo(b.price));

    if (b.length === 0) {
        // fallback: try createDefaultBins from pool
        const defaultBins = createDefaultBins(pool);
        for (const bin of defaultBins) {
            b.push({ price: toDecimal(bin.price), liquidityX: toDecimal(bin.liquidityX) });
        }
    }

    for (let i = 0; i < b.length; i++) {
        if (remaining.lte(0)) break;
        const bin = b[i];
        if (bin.liquidityX.lte(0)) continue;
        const take = Decimal.min(remaining, bin.liquidityX);
        const dyPiece = take.mul(bin.price);
        dyAcc = dyAcc.plus(dyPiece);
        remaining = remaining.minus(take);
    }

    const dxAfterFee = dxNorm.minus(feePaid);
    const execPrice = dxAfterFee.gt(0) ? dyAcc.div(dxAfterFee) : new Decimal(0);

    // midPrice: weighted average of bins or pool.midPrice if available
    let midPrice = toDecimal(pool.midPrice || pool.price || 0);
    if (midPrice.lte(0) && b.length) {
        const weighted = b.reduce((acc, bin) => acc.plus(bin.price.mul(bin.liquidityX)), new Decimal(0));
        const totalLiq = b.reduce((acc, bin) => acc.plus(bin.liquidityX), new Decimal(0));
        midPrice = totalLiq.gt(0) ? weighted.div(totalLiq) : b[0].price;
    }

    const priceImpact = midPrice.gt(0) && execPrice.gt(0) ? midPrice.minus(execPrice).abs().div(midPrice) : new Decimal(0);
    const exhausted = remaining.gt(0);

    return { dy: dyAcc, feePaid, executionPrice: execPrice, midPrice, priceImpact, exhausted };
}

/**
 * Helper to create default bins for DLMM if none found
 * Uses actual pool reserves to create realistic bins based on current price and liquidity
 */
function createDefaultBins(pool = {}) {
    // Try to get real price from reserves
    let midPrice = toDecimal(pool.midPrice || pool.price || 0);
    const xReserve = toDecimal(pool.xReserve || 0);
    const yReserve = toDecimal(pool.yReserve || 0);

    // If no midPrice provided, calculate from reserves (y/x = price)
    if (midPrice.lte(0) && xReserve.gt(0) && yReserve.gt(0)) {
        // Normalize reserves to human units for price calculation
        const baseDecimals = pool.baseDecimals || 0;
        const quoteDecimals = pool.quoteDecimals || 0;
        const xHuman = normalizeAmount(xReserve, baseDecimals, false);
        const yHuman = normalizeAmount(yReserve, quoteDecimals, false);
        midPrice = yHuman.div(xHuman);
    }

    // If still no price, use fallback
    if (midPrice.lte(0)) {
        midPrice = new Decimal(1);
    }

    // Use actual reserve-based liquidity instead of arbitrary 100000
    let totalLiquidity = xReserve.gt(0) ? normalizeAmount(xReserve, pool.baseDecimals || 0, false) : new Decimal(100000);
    if (totalLiquidity.lte(0)) {
        totalLiquidity = new Decimal(100000);
    }

    const perBin = totalLiquidity.div(5);

    return [
        { price: midPrice.mul(0.98), liquidityX: perBin },
        { price: midPrice.mul(0.99), liquidityX: perBin },
        { price: midPrice, liquidityX: perBin },
        { price: midPrice.mul(1.01), liquidityX: perBin },
        { price: midPrice.mul(1.02), liquidityX: perBin }
    ];
}

async function computeTotalCostTokenOut({
    inputAtomic,
    inputDecimals,

    midPrice,
    executionPrice,

    outputDecimals,
    estimatedOnchainFeeHuman = 0
}) {
    const dxHuman = toDecimal(inputAtomic)
        .div(Decimal.pow(10, inputDecimals))

    const mid = toDecimal(midPrice || 0)
    const exec = toDecimal(executionPrice || 0)

    // Slippage measured in TOKEN-OUT (human)
    let slippageCostTokenOutHuman = new Decimal(0)

    if (mid.gt(0) && exec.gt(0)) {
        slippageCostTokenOutHuman =
            mid.minus(exec).abs().mul(dxHuman)
    }

    const onchainFeeHuman = toDecimal(estimatedOnchainFeeHuman)

    const totalCostTokenOutHuman =
        slippageCostTokenOutHuman.plus(onchainFeeHuman)

    const totalCostTokenOutAtomic =
        totalCostTokenOutHuman
            .mul(Decimal.pow(10, outputDecimals))
            .floor()

    const priceImpact =
        mid.gt(0) && exec.gt(0)
            ? mid.minus(exec).abs().div(mid)
            : new Decimal(0)

    return {
        totalCostTokenOutHuman,
        totalCostTokenOutAtomic,
        breakdown: {
            inputAtomic: inputAtomic.toString(),
            inputDecimals,
            dxHuman: dxHuman.toString(),

            midPrice: mid.toString(),
            executionPrice: exec.toString(),
            priceImpact: priceImpact.toString(),

            slippageCostTokenOutHuman:
                slippageCostTokenOutHuman.toString(),

            estimatedOnchainFeeTokenOutHuman:
                onchainFeeHuman.toString()
        }
    }
}




/**
 * Calculate mid price from reserves for CPMM and CLMM pools
 * Returns price as Decimal (token1 per token0)
 */
async function calculateMidPrice(pool) {
    if (pool.type === 'cpmm') {
        const x = new Decimal(pool.xReserve);
        const y = new Decimal(pool.yReserve);
        if (x.isZero()) return new Decimal(0);
        return y.div(x); // token1 per token0
    }

    if (pool.type === 'clmm') {
        const x = new Decimal(pool.xReserve);
        const y = new Decimal(pool.yReserve);
        if (x.isZero()) return new Decimal(0);
        return y.div(x); // token1 per token0
    }

    if (pool.type === 'dlmm') {
        const x = new Decimal(pool.liquidityX || 0);
        const y = new Decimal(pool.liquidityY || 0);
        if (x.isZero()) return new Decimal(0);
        return y.div(x); // token1 per token0
    }

    return new Decimal(0);
}

/**
 * processSwap: unified entrypoint
 * - pool: normalized pool object (must include type: 'cpmm'|'clmm'|'dlmm')
 * - dx: input amount in base units (either human units or atomic depending on omitDenorm)
 * - opts: { feeRate, omitDenorm, isReverse, bins, segments }
 *
 * returns the engine result object with Decimal fields.
 */
async function processSwap({ pool = {}, dx = 0, opts = {} }) {
    const type = (pool.type || '').toString().toLowerCase();
    const feeRate = opts.feeRate !== undefined ? opts.feeRate : (pool.feePct ?? pool.feeRate ?? pool.fee ?? 0);
    const omitDenorm = !!opts.omitDenorm;
    const isReverse = !!opts.isReverse;

    if (!type || type === 'cpmm' || type === 'amm' || type === 'constant_product') {
        // For CPMM, handle reverse swaps by swapping x and y
        let baseDecimals = pool.baseDecimals !== undefined ? pool.baseDecimals : (pool.baseToken && pool.baseToken.decimals) || 0;
        let quoteDecimals = pool.quoteDecimals !== undefined ? pool.quoteDecimals : (pool.quoteToken && pool.quoteToken.decimals) || 0;
        let xRes = omitDenorm ? toDecimal(pool.xReserve || 0) : normalizeAmount(pool.xReserve || 0, baseDecimals, false);
        let yRes = omitDenorm ? toDecimal(pool.yReserve || 0) : normalizeAmount(pool.yReserve || 0, quoteDecimals, false);

        if (isReverse) {
            // Swap direction: quote → base (use quote decimals for input)
            const dxNorm = omitDenorm ? toDecimal(dx) : normalizeAmount(dx, quoteDecimals, false);
            // Swap x and y reserves for reverse direction
            return simulateCPMM({ xReserve: yRes, yReserve: xRes, dx: dxNorm, feeRate });
        } else {
            // Normal direction: base → quote
            const dxNorm = omitDenorm ? toDecimal(dx) : normalizeAmount(dx, baseDecimals, false);
            return simulateCPMM({ xReserve: xRes, yReserve: yRes, dx: dxNorm, feeRate });
        }
    } else if (type === 'clmm' || type === 'concentrated') {
        // segments may be passed via opts.segments or pool.clmm.segments
        const segments = opts.segments || (pool.clmm && pool.clmm.segments) || null;
        return simulateCLMM({ pool, dx, feeRate, omitDenorm, isReverse });
    } else if (type === 'dlmm' || type === 'bin' || type === 'liquidity_bins') {
        const bins = opts.bins || pool.dlmm?.bins || pool.bins || [];

        // If no meaningful bins available and we have reserves, use CPMM fallback
        if (bins.length === 0 && pool.xReserve && pool.yReserve) {
            // console.log('      [processSwap] DLMM pool with no bins, falling back to CPMM simulation');
            let baseDecimals = pool.baseDecimals !== undefined ? pool.baseDecimals : (pool.baseToken && pool.baseToken.decimals) || 0;
            let quoteDecimals = pool.quoteDecimals !== undefined ? pool.quoteDecimals : (pool.quoteToken && pool.quoteToken.decimals) || 0;
            let xRes = omitDenorm ? toDecimal(pool.xReserve || 0) : normalizeAmount(pool.xReserve || 0, baseDecimals, false);
            let yRes = omitDenorm ? toDecimal(pool.yReserve || 0) : normalizeAmount(pool.yReserve || 0, quoteDecimals, false);

            if (isReverse) {
                // Swap direction: quote → base
                const dxNorm = omitDenorm ? toDecimal(dx) : normalizeAmount(dx, quoteDecimals, false);
                return simulateCPMM({ xReserve: yRes, yReserve: xRes, dx: dxNorm, feeRate });
            } else {
                // Normal direction: base → quote
                const dxNorm = omitDenorm ? toDecimal(dx) : normalizeAmount(dx, baseDecimals, false);
                return simulateCPMM({ xReserve: xRes, yReserve: yRes, dx: dxNorm, feeRate });
            }
        }

        return simulateDLMM({ pool, bins, dx, feeRate, omitDenorm, isReverse });
    } else {
        // unknown: try CLMM first, then DLMM, then CPMM fallback
        try {
            return await simulateCLMM({ pool, dx, feeRate, omitDenorm, isReverse });
        } catch (e) { }
        try {
            return await simulateDLMM({ pool, bins: pool.dlmm?.bins || [], dx, feeRate, omitDenorm });
        } catch (e) { }
        // final fallback CPMM using reserves
        return simulateCPMM({
            xReserve: omitDenorm ? toDecimal(pool.xReserve || 0) : normalizeAmount(pool.xReserve || 0, pool.baseDecimals || 0, false),
            yReserve: omitDenorm ? toDecimal(pool.yReserve || 0) : normalizeAmount(pool.yReserve || 0, pool.quoteDecimals || 0, false),
            dx: omitDenorm ? toDecimal(dx) : normalizeAmount(dx, pool.baseDecimals || 0, false),
            feeRate
        });
    }
}


// ALWAYS return HUMAN units.
// ALWAYS accept ATOMIC input.
// ALWAYS use pool.baseDecimals / pool.quoteDecimals.
module.exports.processSwap = function processSwap({ pool, dx, opts = {} }) {
    const feeRate = new Decimal(opts.feeRate ?? pool.fee ?? 0);

    const baseDecimals = pool.baseDecimals ?? pool.baseToken?.decimals ?? 9;
    const quoteDecimals = pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6;

    // dx is ALWAYS atomic from caller
    const dxAtomic = new Decimal(dx);
    const dxHuman = dxAtomic.div(Decimal.pow(10, baseDecimals));

    // DEBUG: Log first few calls
    if (global._swapCallCount === undefined) global._swapCallCount = 0;
    global._swapCallCount++;
    const isFirstCall = (global._swapCallCount <= 3);

    if (isFirstCall) {
        console.log(`\n   🔬 PROCESSOR.processSwap Call #${global._swapCallCount}:`);
        console.log(`      dx (atomic): ${dxAtomic.toString()}`);
        console.log(`      dx (human): ${dxHuman.toString()}`);
        console.log(`      feeRate: ${feeRate.toString()}`);
        console.log(`      pool.liquidityX: ${pool.liquidityX || pool.xReserve || 'N/A'}`);
        console.log(`      pool.liquidityY: ${pool.liquidityY || pool.yReserve || 'N/A'}`);
    }

    // fee
    const feePaidHuman = dxHuman.mul(feeRate);
    const dxAfterFeeHuman = dxHuman.minus(feePaidHuman);

    if (isFirstCall) {
        console.log(`      feePaidHuman: ${feePaidHuman.toString()}`);
        console.log(`      dxAfterFeeHuman: ${dxAfterFeeHuman.toString()}`);
    }

    // reserves (atomic → human)
    // Support multiple reserve field names: xReserve, reserve_x_amount, liquidityX
    const xReserveAtomic = new Decimal(
        pool.xReserve ?? pool.reserve_x_amount ?? pool.liquidityX ?? 0
    );
    const yReserveAtomic = new Decimal(
        pool.yReserve ?? pool.reserve_y_amount ?? pool.liquidityY ?? 0
    );

    const x = xReserveAtomic.div(Decimal.pow(10, baseDecimals));
    const y = yReserveAtomic.div(Decimal.pow(10, quoteDecimals));

    if (isFirstCall) {
        console.log(`      x (human reserves): ${x.toString()}`);
        console.log(`      y (human reserves): ${y.toString()}`);
    }

    // CLMM / DLMM vs XYK detection
    if (pool.poolType === "clmm" && pool.clmm?.segments?.length > 0) {
        // --- simple CLMM execution using constant product approximation ---
        const k = x.mul(y);
        const newX = x.plus(dxAfterFeeHuman);
        const newY = k.div(newX);

        const dyHuman = y.minus(newY);

        const midPrice = y.div(x);
        const execPrice = dyHuman.div(dxAfterFeeHuman);
        const priceImpact = execPrice.minus(midPrice).div(midPrice).abs();

        if (isFirstCall) {
            console.log(`      dyHuman: ${dyHuman.toString()}`);
            console.log(`      execPrice: ${execPrice.toString()}`);
            console.log(`      priceImpact: ${priceImpact.toString()}`);
        }

        return {
            dy: dyHuman,
            feePaid: feePaidHuman,
            executionPrice: execPrice,
            midPrice,
            priceImpact
        };
    }

    // default XYK
    const k = x.mul(y);
    const newX = x.plus(dxAfterFeeHuman);
    const newY = k.div(newX);
    const dyHuman = y.minus(newY);

    const midPrice = y.div(x);
    const execPrice = dyHuman.div(dxAfterFeeHuman);
    const priceImpact = execPrice.minus(midPrice).div(midPrice).abs();

    if (isFirstCall) {
        console.log(`      dyHuman: ${dyHuman.toString()}`);
        console.log(`      midPrice: ${midPrice.toString()}`);
        console.log(`      execPrice: ${execPrice.toString()}`);
        console.log(`      priceImpact: ${priceImpact.toString()}`);
    }

    return {
        dy: dyHuman,
        feePaid: feePaidHuman,
        executionPrice: execPrice,
        midPrice,
        priceImpact
    };
};

// ================================
// COST calculator — USES SIMULATION RESULT
// ================================
// This function reports costs from the simulation, NOT recalculates them
// Fees are ALREADY applied in processSwap, so we just report them here
module.exports.computeTotalCostTokenOut = function computeTotalCostTokenOut(pool, amountAtomic, opts = {}) {
    // BRIDGE: Convert old calling convention to new analytical function
    const baseDecimals = pool.baseDecimals ?? pool.baseToken?.decimals ?? 9;
    const quoteDecimals = pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6;

    // Get prices from pool or opts
    const midPrice = opts.midPrice ?? pool.midPrice ??
        (pool.xReserve && pool.yReserve ? toDecimal(pool.yReserve).div(toDecimal(pool.xReserve)) : 0);
    const executionPrice = opts.executionPrice ?? pool.executionPrice ?? midPrice;

    // Call the new analytical function
    const result = computeTotalCostTokenOut({
        inputAtomic: amountAtomic,
        inputDecimals: baseDecimals,
        midPrice: midPrice,
        executionPrice: executionPrice,
        outputDecimals: quoteDecimals,
        estimatedOnchainFeeHuman: opts.estimatedOnchainFeeTokenOut || 0
    });

    // Return in the expected format for backward compatibility
    if (opts.returnBreakdown) {
        return result.breakdown;
    }

    return result.totalCostTokenOutHuman.toString();
};

module.exports = {
    processSwap,
    computeTotalCostTokenOut,
    simulateCLMM,
    simulateDLMM,
    calculateMidPrice
}

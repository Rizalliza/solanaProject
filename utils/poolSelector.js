// poolSelector.js
// Mode B selection with two-layer selection:
// Layer 1: cost filter using computeTotalCostTokenOut
// Layer 2: choose highest priceDiff among survivors

const Decimal = require('decimal.js');

function computeScoreForPool(candidate, weights = {}) {
    // candidate should contain:
    // { pool, quote, totalCostTokenOut, executionPrice, midPrice, priceImpact, liquidityScore, expectedProfitToken }
    const w = Object.assign({ priceDiff: 0.45, cost: 0.30, slippage: 0.15, liquidity: 0.10 }, weights);
    const mid = new Decimal(candidate.midPrice || candidate.quote?.midPrice || 0);
    const exec = new Decimal(candidate.executionPrice || candidate.quote?.executionPrice || 0);
    const priceDiffPct = mid.gt(0) ? exec.minus(mid).abs().div(mid) : new Decimal(0);
    const cost = new Decimal(candidate.totalCostTokenOut || candidate.cost || 0); // lower is better
    const slippage = new Decimal(candidate.priceImpact || 0);
    const liquidity = new Decimal(candidate.liquidityScore || 0);

    // Normalize cost and liquidity to comparable scales (simple heuristics)
    // costNormalized: we invert cost so lower cost -> higher value, scale by 1/(1+cost)
    const costNorm = cost.gte(0) ? new Decimal(1).div(cost.plus(1)) : new Decimal(1);
    // liquidityNorm: map to 0..1 by tanh heuristic
    const liquidityNorm = liquidity.gt(0) ? Decimal.min(new Decimal(1), Decimal.sqrt(liquidity).div(100)) : new Decimal(0);

    const score = priceDiffPct.mul(w.priceDiff)
        .plus(costNorm.mul(w.cost))
        .minus(slippage.mul(w.slippage))
        .plus(liquidityNorm.mul(w.liquidity));

    return { score, priceDiffPct, costNorm, liquidityNorm };
}

/**
 * Two-layer selector:
 *  - evaluatedPools: array of candidate objects with computed fields:
 *    { pool, quote, totalCostTokenOut, executionPrice, midPrice, priceImpact, liquidityScore, expectedProfitToken }
 *  - opts:
 *    - layer2CostThresholdPct: fraction (e.g., 0.01 -> allow pools within 1% cost of best)
 *    - minPriceDiffPct: minimum price diff to consider
 */
function selectBestPool(evaluatedPools = [], opts = {}) {
    const { layer2CostThresholdPct = 0.01, minPriceDiffPct = 0.0005, weights = {} } = opts;

    if (!Array.isArray(evaluatedPools) || evaluatedPools.length === 0) return null;

    // Layer 1: compute totalCostTokenOut (should be precomputed by evaluator) and pick best cost
    const sortedByCost = evaluatedPools
        .map(p => ({ ...p, totalCostTokenOut: p.totalCostTokenOut || p.cost || 0 }))
        .sort((a, b) => new Decimal(a.totalCostTokenOut).comparedTo(new Decimal(b.totalCostTokenOut)));

    const bestCost = new Decimal(sortedByCost[0].totalCostTokenOut || 0);

    // Filter survivors: pools within threshold of the best cost
    const survivors = sortedByCost.filter(p => {
        const cost = new Decimal(p.totalCostTokenOut || 0);
        if (bestCost.lte(0)) return true;
        const rel = cost.minus(bestCost).div(bestCost);
        return rel.lte(layer2CostThresholdPct); // allow those within threshold
    });

    // For survivors, compute priceDiff and score
    const scored = survivors.map(p => {
        const execPrice = new Decimal(p.executionPrice || p.quote?.executionPrice || 0);
        const mid = new Decimal(p.midPrice || p.quote?.midPrice || 0);
        const priceDiffPct = mid.gt(0) ? execPrice.minus(mid).div(mid).abs() : new Decimal(0);
        p.priceDiffPct = priceDiffPct;
        p.expectedProfitToken = new Decimal(p.expectedProfitToken || 0);
        const scoring = computeScoreForPool(p, weights);
        p.score = scoring.score;
        p._metrics = scoring;
        return p;
    });

    // Optionally filter by minPriceDiffPct
    const filtered = scored.filter(p => p.priceDiffPct.gte(minPriceDiffPct) || (p.expectedProfitToken && new Decimal(p.expectedProfitToken).gt(0)));

    if (filtered.length === 0) {
        return null;
    }

    // Pick highest score
    filtered.sort((a, b) => new Decimal(b.score).comparedTo(new Decimal(a.score)));
    const best = filtered[0];

    return best;
}

module.exports = { selectBestPool, computeScoreForPool };

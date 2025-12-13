// quoteEngineAdapter.js
// Thin adapter that standardizes quoting calls to your math engine / processor or quoteEngineer
// Returns normalized quote object

const path = require('path');
const Decimal = require('decimal.js');
const processor = require('./processor');

async function init(ctx = {}) {
    // nothing heavy - placeholder for future caching or oracle init (USD feeds)
    return true;
}
async function quotePool({ connection, pool, amount = '10' }) {
    // Determine type and call processor.processSwap
    const res =
        // NEW (consistent: pass atomic -> processor will normalize)
        await processor.processSwap({
            pool: pool,                               // reserves are atomic
            dx: amount.toString(),                    // atomic amount (string)
            opts: { feeRate: pool.fee || 0, omitDenorm: false }
        });
    // compute liquidityScore: simple heuristic based on pool reserves or liquidity
    const liquidityScore = pool.liquidity ? new Decimal(pool.liquidity) : (pool.xReserve ? new Decimal(pool.xReserve) : new Decimal(0));
    return {
        pool,
        executionPrice: res.executionPrice,
        dy: res.dy,
        feePaid: res.feePaid,
        midPrice: res.midPrice,
        priceImpact: res.priceImpact,
        liquidityScore
    };
}

async function getReferencePrice({ pool }) {
    // get market mid/spot from pool metadata or external oracle if available
    if (pool.midPrice) return new Decimal(pool.midPrice);
    if (pool.price) return new Decimal(pool.price);
    // fallback: compute from reserves if available
    if (pool.xReserve && pool.yReserve) {
        return new Decimal(pool.yReserve).div(new Decimal(pool.xReserve));
    }
    return new Decimal(0);
}

module.exports = { init, quotePool, getReferencePrice };

/**
 * POOL FILTERING UTILITIES
 * 
 * Handles:
 * - Minimum liquidity filtering (>= $1M)
 * - Lowest fee tier selection per DEX
 * - Pool validation and scoring
 */

'use strict';

const Decimal = require('decimal.js');
const config = require('../config');
const logger = require('./logger');

Decimal.set({ precision: 60, rounding: Decimal.ROUND_FLOOR });

/**
 * Estimate pool liquidity in USD
 * Uses current price to convert reserves to a common unit (estimated)
 */
function estimatePoolLiquidity(pool) {
    try {
        let liquidity = new Decimal(0);

        // CPMM: liquidity = sqrt(x * y)
        if (pool.type === 'cpmm' && pool.xReserve && pool.yReserve) {
            const x = new Decimal(pool.xReserve.toString());
            const y = new Decimal(pool.yReserve.toString());
            const product = x.mul(y);
            // sqrt approximation
            liquidity = product.sqrt();
        }
        // CLMM/Whirlpool: use reported liquidity field
        else if (pool.liquidity) {
            liquidity = new Decimal(pool.liquidity.toString());
        }
        // Fallback: use reserves
        else if (pool.xReserve || pool.yReserve) {
            const x = pool.xReserve ? new Decimal(pool.xReserve.toString()) : new Decimal(0);
            const y = pool.yReserve ? new Decimal(pool.yReserve.toString()) : new Decimal(0);
            liquidity = x.plus(y);
        }

        return liquidity;
    } catch (e) {
        logger.warn('PoolFiltering', `⚠️ Could not estimate liquidity for pool ${pool.poolAddress}: ${e.message}`);
        return new Decimal(0);
    }
}

/**
 * Check if pool meets minimum liquidity requirement ($1M)
 * Note: This is a rough estimate. For precise USD values, integrate with price feeds.
 */
function meetsMinimumLiquidity(pool, minLiquidityEstimate = config.MIN_POOL_LIQUIDITY_USD) {
    // For now, we use a heuristic: if any reserve is > 1M tokens, assume sufficient liquidity
    // In production, integrate with price oracle for exact USD values

    if (pool.xReserve) {
        const xRes = typeof pool.xReserve === 'number'
            ? pool.xReserve
            : new Decimal(pool.xReserve.toString()).toNumber();
        if (xRes > minLiquidityEstimate * 0.5) return true; // Rough heuristic
    }

    if (pool.yReserve) {
        const yRes = typeof pool.yReserve === 'number'
            ? pool.yReserve
            : new Decimal(pool.yReserve.toString()).toNumber();
        if (yRes > minLiquidityEstimate * 0.5) return true;
    }

    if (pool.liquidity) {
        const liq = typeof pool.liquidity === 'number'
            ? pool.liquidity
            : new Decimal(pool.liquidity.toString()).toNumber();
        if (liq > minLiquidityEstimate * 10) return true; // CLMM liquidity is different scale
    }

    return false;
}

/**
 * Get the lowest fee tier from available tiers
 */
function getLowestFeeForDex(dex, poolType) {
    const tiers = config.DEX_FEE_TIERS[dex];
    if (!tiers) {
        logger.warn('PoolFiltering', `⚠️ No fee tiers configured for DEX: ${dex}`);
        return null;
    }

    const typeTiers = tiers[poolType];
    if (!typeTiers || typeTiers.length === 0) {
        logger.warn('PoolFiltering', `⚠️ No fee tiers for ${dex} ${poolType}`);
        return null;
    }

    // Return the lowest fee (first element, assuming sorted)
    return Math.min(...typeTiers);
}

/**
 * Filter pools by minimum liquidity and extract ALL qualifying pools (>$1M)
 * Strategy: Keep ALL pools with sufficient liquidity for pool-level ranking
 * No DEX-level filtering - individual pools are ranked by cost analysis
 */
function filterPoolsByLiquidityAndFee(pools) {
    if (!Array.isArray(pools) || pools.length === 0) {
        logger.warn('PoolFiltering', '⚠️ No pools provided for filtering');
        return [];
    }

    logger.info('PoolFiltering', `📊 Extracting ALL qualifying pools from ${pools.length} candidates...`);

    // Filter ONLY by minimum liquidity - keep ALL qualifying pools
    const liquidFiltered = pools.filter(pool => {
        if (!pool.dex || !pool.type) {
            logger.debug('PoolFiltering', `⏭️ Pool ${pool.poolAddress} missing dex or type`);
            return false;
        }

        const meetsBased = meetsMinimumLiquidity(pool);
        if (!meetsBased) {
            logger.debug('PoolFiltering', `❌ Pool ${pool.poolAddress} rejected: insufficient liquidity`);
        } else {
            const fee = ((pool.feePct || pool.feeTier || 0) * 100).toFixed(3);
            logger.info('PoolFiltering', `✅ Pool ${pool.poolAddress} accepted: ${pool.dex} ${pool.type} (fee: ${fee}%)`);
        }
        return meetsBased;
    });

    logger.info('PoolFiltering', `💰 ${liquidFiltered.length} pools passed liquidity filter (>= $${config.MIN_POOL_LIQUIDITY_USD}M)`);

    // Add metadata for pool-level ranking but DON'T filter by DEX
    const allQualifyingPools = liquidFiltered.map(pool => ({
        ...pool,
        qualifyingPool: true,
        liquidityRank: null, // To be calculated by ranking system
        costRank: null, // To be calculated by cost analysis
        feeSource: 'qualifying-pool'
    }));

    logger.info('PoolFiltering', `✅ Extracted ${allQualifyingPools.length} qualifying pools for route construction`);
    logger.info('PoolFiltering', `🎯 Strategy: ALL pools >$1M kept for individual cost ranking`);

    // Log distribution
    const dexCounts = allQualifyingPools.reduce((acc, pool) => {
        const key = `${pool.dex}_${pool.type}`;
        acc[key] = (acc[key] || 0) + 1;
        return acc;
    }, {});

    logger.info('PoolFiltering', '📊 Pool distribution:');
    Object.entries(dexCounts).forEach(([dexType, count]) => {
        logger.info('PoolFiltering', `   ${dexType.replace('_', ' ').toUpperCase()}: ${count} pools`);
    });

    return allQualifyingPools;
}

/**
 * Score pools for routing optimization
 */
function scorePool(pool) {
    let score = 0;

    // Liquidity score (higher is better)
    const liq = estimatePoolLiquidity(pool);
    score += Math.min(liq.toNumber() / 10000000, 100); // Cap at 100

    // Fee score (lower fees are better)
    const fee = pool.feePct || 0;
    score -= fee * 100; // Penalize by 100x fee percentage

    // DEX score (historical performance)
    const dexScores = {
        raydium: 25,
        orca: 20,
        meteora: 15
    };
    score += dexScores[pool.dex] || 10;

    return Math.max(0, score);
}

/**
 * Sort pools by score (routing preference)
 */
function rankPoolsByScore(pools) {
    const scored = pools.map(p => ({
        pool: p,
        score: scorePool(p)
    }));

    return scored
        .sort((a, b) => b.score - a.score)
        .map(s => s.pool);
}

module.exports = {
    estimatePoolLiquidity,
    meetsMinimumLiquidity,
    getLowestFeeForDex,
    filterPoolsByLiquidityAndFee,
    scorePool,
    rankPoolsByScore
};
// node utils/poolFiltering.js

// meteoraLivePools.js
//
// Live Meteora DLMM pool loader that:
//  - Uses your existing FINAL_reserves_pool_array.json for token metadata
//  - Fetches fresh reserves from EnhancedFreshReserveFetcher (Meteora SDK inside)
//  - Normalizes to the shape your processor & arbFlow expect
//
// Requires:
//   - ./output/FINAL_reserves_pool_array.json
//   - ./extractor/enhancedFreshReserveFetcher.js exporting EnhancedFreshReserveFetcher
//   - decimal.js

const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');

const { EnhancedFreshReserveFetcher } = require('../enhancedFreshReserveFetcher.js');

// Default pools metadata JSON (no longer trusted for reserves, only for mints/decimals/symbols)
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_POOLS_JSON = path.join(PROJECT_ROOT, 'output', 'FINAL_reserves_pool_array.json');

// -------------------------
// Small helpers
// -------------------------

function toDecimal(v) {
    try { return new Decimal(v); } catch (e) { return new Decimal(0); }
}

function isValidBase58(address) {
    if (!address || typeof address !== 'string') return false;
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    if (address.length < 32 || address.length > 44) return false;
    for (let i = 0; i < address.length; i++) {
        if (alphabet.indexOf(address[i]) === -1) return false;
    }
    return true;
}

// Ensure decimals for known tokens
function normalizeDecimals(baseToken, quoteToken, baseDecimals, quoteDecimals) {
    const b = (baseToken?.symbol || '').toUpperCase();
    const q = (quoteToken?.symbol || '').toUpperCase();

    let bd = baseDecimals;
    let qd = quoteDecimals;

    if (b === 'SOL' || b === 'WSOL') bd = 9;
    if (q === 'SOL' || q === 'WSOL') qd = 9;
    if (b === 'USDC') bd = 6;
    if (q === 'USDC') qd = 6;

    // default fallbacks
    if (bd == null) bd = 9;
    if (qd == null) qd = 6;

    return { baseDecimals: bd, quoteDecimals: qd };
}

// -------------------------
// 1) Load raw pools metadata (no live reserves)
// -------------------------

/**
 * Load raw pools from FINAL_reserves_pool_array.json, but only for:
 *   - dex === 'meteora'
 *   - poolType includes 'dlmm'
 * We use this ONLY for metadata (mints, symbols, decimals, fee, ids).
 */
function loadMeteoraMetadata(poolsJsonPath = DEFAULT_POOLS_JSON) {
    if (!fs.existsSync(poolsJsonPath)) {
        console.warn('[meteoraLivePools] Pools JSON not found:', poolsJsonPath);
        return [];
    }

    let parsed;
    try {
        const raw = fs.readFileSync(poolsJsonPath, 'utf8');
        parsed = JSON.parse(raw);
    } catch (e) {
        console.warn('[meteoraLivePools] Failed to parse pools JSON:', e.message);
        return [];
    }

    if (!Array.isArray(parsed)) {
        console.warn('[meteoraLivePools] Pools JSON is not an array');
        return [];
    }

    const meteoraPools = parsed.filter(p => {
        const dex = (p.dex || '').toLowerCase();
        const pt = (p.poolType || p.type || '').toString().toLowerCase();
        return dex === 'meteora' && pt.includes('dlmm');
    });

    console.log(`[meteoraLivePools] Loaded ${meteoraPools.length} Meteora DLMM pools from metadata`);

    return meteoraPools;
}

// -------------------------
// 2) Normalize + enrich with fresh reserves
// -------------------------

/**
 * Build a normalized base pool object from metadata only (no reserves).
 * This matches the shape your processor & arbFlow expect.
 */
function normalizeMeteoraPoolFromMetadata(raw) {
    const poolAddress =
        raw.id ||
        raw.address ||
        raw.poolAddress ||
        raw.raw?.address ||
        null;

    if (!poolAddress || !isValidBase58(poolAddress)) {
        throw new Error(`Invalid or missing pool address in metadata: ${poolAddress}`);
    }

    const baseToken = {
        mint: raw.baseToken?.mint || raw.raw?.mint_x || raw.baseMint || null,
        symbol: raw.baseToken?.symbol || raw.raw?.baseSymbol || raw.baseSymbol || 'UNKNOWN',
        decimals:
            raw.baseToken?.decimals ??
            raw.priceCalculation?.baseDecimals ??
            raw.baseDecimals ??
            9
    };

    const quoteToken = {
        mint: raw.quoteToken?.mint || raw.raw?.mint_y || raw.quoteMint || null,
        symbol: raw.quoteToken?.symbol || raw.raw?.quoteSymbol || raw.quoteSymbol || 'UNKNOWN',
        decimals:
            raw.quoteToken?.decimals ??
            raw.priceCalculation?.quoteDecimals ??
            raw.quoteDecimals ??
            6
    };

    const { baseDecimals, quoteDecimals } = normalizeDecimals(
        baseToken,
        quoteToken,
        baseToken.decimals,
        quoteToken.decimals
    );

    // Fee: prefer explicit decimal fee; if only basis points string is present, convert
    let fee = 0;
    if (raw.fee != null) {
        fee = Number(raw.fee) || 0;
    } else if (raw.raw && raw.raw.base_fee_percentage != null) {
        // Some Meteora APIs express fee in %, e.g., "0.01" for 0.01% (=> 0.0001 decimal)
        const pct = Number(raw.raw.base_fee_percentage) || 0;
        fee = pct / 100; // pct is percent, so divide by 100 to get decimal (e.g., 0.01% -> 0.0001)
    }

    return {
        poolAddress,
        poolType: 'dlmm',
        dex: 'meteora',

        baseToken,
        quoteToken,
        baseDecimals,
        quoteDecimals,

        // reserves will be filled with live data
        xReserve: '0',
        yReserve: '0',

        // for DLMM we may additionally store bins later, but not required for XYK-ish sim
        bins: raw.bins || raw.dlmm?.bins || null,
        clmm: null,

        fee,

        // midPrice will be recomputed from live reserves
        midPrice: raw.realPriceFromReserves || raw.priceCalculation?.realPrice || 0,

        // keep original for debugging
        _original: raw
    };
}

/**
 * Enrich a SINGLE normalized pool with fresh reserves from EnhancedFreshReserveFetcher.
 *
 * @param {object} connection - solana web3 connection
 * @param {object} poolMeta - raw pool metadata from FINAL_reserves_pool_array.json
 * @param {EnhancedFreshReserveFetcher} fetcher - instance
 * @returns {Promise<object>} normalized + live pool
 */
async function enrichMeteoraPoolWithReserves(connection, poolMeta, fetcher) {
    const basePool = normalizeMeteoraPoolFromMetadata(poolMeta);

    let fresh;
    try {
        fresh = await fetcher.fetchPoolReserves(
            basePool.poolAddress,
            'dlmm',
            'meteora',
            connection
        );
    } catch (e) {
        console.warn(
            `[meteoraLivePools] Fetch failed for ${basePool.poolAddress}: ${e.message}`
        );
        return basePool; // fallback: return metadata-only pool (not ideal but safe)
    }

    if (
        !fresh ||
        fresh.error ||
        fresh.xReserve == null ||
        fresh.yReserve == null
    ) {
        console.warn(
            `[meteoraLivePools] Invalid fresh reserve data for ${basePool.poolAddress}: ${fresh && fresh.error}`
        );
        return basePool;
    }

    // xReserve / yReserve are expected to be atomic integers (as strings or numbers)
    const xReserveAtomic = fresh.xReserve ?? fresh.reserveA;
    const yReserveAtomic = fresh.yReserve ?? fresh.reserveB;

    const enriched = {
        ...basePool,
        xReserve: String(xReserveAtomic),
        yReserve: String(yReserveAtomic),
        liquidityX: fresh.liquidityX || xReserveAtomic,
        liquidityY: fresh.liquidityY || yReserveAtomic,
        _reserveSource: 'live',
        _freshTimestamp: fresh.timestamp || Date.now()
    };

    // Recompute midPrice from live reserves
    const xHuman = toDecimal(enriched.xReserve).div(
        Decimal.pow(10, enriched.baseDecimals)
    );
    const yHuman = toDecimal(enriched.yReserve).div(
        Decimal.pow(10, enriched.quoteDecimals)
    );

    if (xHuman.gt(0)) {
        const mid = yHuman.div(xHuman);
        enriched.midPrice = mid.toString();
    }

    return enriched;
}

/**
 * Batch-enrich many Meteora pools with live reserves.
 *
 * @param {object} connection - solana web3 connection
 * @param {string} poolsJsonPath - path to FINAL_reserves_pool_array.json
 * @returns {Promise<object[]>} array of normalized + live pools
 */
async function loadMeteoraLivePools(connection, poolsJsonPath = DEFAULT_POOLS_JSON) {
    const metaPools = loadMeteoraMetadata(poolsJsonPath);
    if (metaPools.length === 0) return [];

    const fetcher = new EnhancedFreshReserveFetcher({
        maxRequestsPerMinute: 100,
        maxRetries: 2,
        retryDelay: 1000
    });

    console.log(
        `[meteoraLivePools] Fetching live reserves for ${metaPools.length} Meteora DLMM pools...`
    );

    const out = [];
    let success = 0;
    let fail = 0;

    for (const meta of metaPools) {
        try {
            const enriched = await enrichMeteoraPoolWithReserves(
                connection,
                meta,
                fetcher
            );
            if (enriched._reserveSource === 'live') success++;
            else fail++;
            out.push(enriched);
        } catch (e) {
            console.warn(
                `[meteoraLivePools] Error enriching pool ${meta.id || meta.address}: ${e.message}`
            );
            fail++;
        }
    }

    console.log(
        `[meteoraLivePools] Live enrichment done: ${success} live, ${fail} fallback (metadata-only)`
    );

    return out;
}

// -------------------------
// Simple wrapper to integrate with your arbFlow
// -------------------------

/**
 * getPoolsForPairMeteora - drop-in replacement for getPoolsForPair but using LIVE Meteora DLMM pools.
 *
 * @param {object} connection - solana web3 connection
 * @param {string} pair - e.g. "SOL/USDC"
 * @param {string} poolsJsonPath - path to FINAL_reserves_pool_array.json
 * @returns {Promise<object[]>}
 */
async function getPoolsForPairMeteora(connection, pair = 'SOL/USDC', poolsJsonPath = DEFAULT_POOLS_JSON) {
    const all = await loadMeteoraLivePools(connection, poolsJsonPath);

    if (!pair) return all;

    const [b, q] = pair.split('/').map(s => s && s.trim().toUpperCase());

    return all.filter(p => {
        const base = (p.baseToken.symbol || '').toUpperCase();
        const quote = (p.quoteToken.symbol || '').toUpperCase();
        return (!b || base === b || quote === b) && (!q || base === q || quote === q);
    });
}

// -------------------------
// Exports
// -------------------------

module.exports = {
    loadMeteoraMetadata,
    normalizeMeteoraPoolFromMetadata,
    enrichMeteoraPoolWithReserves,
    loadMeteoraLivePools,
    getPoolsForPairMeteora
};

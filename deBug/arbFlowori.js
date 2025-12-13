// arbFlow2ndBatch_fixed.js
// Full-file replacement: triangular arbitrage flow with correct atomic <-> human propagation
// Assumes processor.js exports: processSwap({pool,dx,opts}) and computeTotalCostTokenOut(pool,amountAtomic,{returnBreakdown})
const Decimal = require('decimal.js');
const path = require('path');
const fs = require('fs');
const { Connection } = require('@solana/web3.js');
const PROJECT_ROOT = path.resolve(__dirname);
const POOLS_JSON = path.join(PROJECT_ROOT, 'output', 'all_pools_enriched.json');
const { EnhancedBatchReserveFetcher } = require('./enhancedBatchReserveFetcher.js');
const { EnhancedFreshReserveFetcher } = require('./enhancedFreshReserveFetcher.js');
const DEFAULT_RPC =
    process.env.SOLANA_RPC_URL ||
    process.env.ALCHEMY_RPC_URL ||
    process.env.QUIKNODE_RPC_ENDPOINT ||
    'https://api.mainnet-beta.solana.com';
const defaultConnection = new Connection(DEFAULT_RPC, 'confirmed');

const processor = require('./utils/processor.js');
const { processSwap, computeTotalCostTokenOut } = processor; // must export processSwap and computeTotalCostTokenOut
let loadAllLivePools = null;
try {
    loadAllLivePools = require('./arbFlowLoader.js').loadAllLivePools;
} catch (e) {
    // optional dependency; fallback to static pools
}
let loaderSDK = null;
try {
    loaderSDK = require('./utils/loaderSDK.js');
} catch (e) {
    // optional
}
// Optional DEX API reserve fetcher (Raydium/Orca/Meteora)
let dexReserveFetcher = null;
try {
    dexReserveFetcher = require('./utils/dexReserveFetcher.js');
} catch (e) {
    // optional
}
let flashloanSwaps = null;
try {
    flashloanSwaps = require('./executor/flashloanSwaps.js');
} catch (e) {
    // optional
}
let swapExecutor = null;
try {
    swapExecutor = require('./executor/swapExecutor.js');
} catch (e) {
    // optional
}
let quoteEngineAdapter = null;
try {
    quoteEngineAdapter = require('./utils/quoteEngineAdapter.js');
} catch (e) {
    // optional
}
let flashEvaluator = null;
try {
    flashEvaluator = require('./utils/flashloanPoolEvaluator.js');
} catch (e) {
    // optional
}
// Missing imports for the merge
const PoolManager = require('./utils/PoolManager.js');
const PoolAddressRegistry = require('./utils/PoolAddressRegistry.js');
const fetcher = new EnhancedBatchReserveFetcher(defaultConnection);
// Small helpers
const sym = s => (s || '').toString().toUpperCase();
const D = x => new Decimal(x || 0);
const { loadMeteoraLivePools } = require('./utils/meteoraLivePools.js');
const { loadRaydiumCpmmLivePools } = require('./utils/raydiumCPMMlivePools.js');
const { loadRaydiumClmmLivePools } = require('./utils/raydiumCLMMlivePools.js');
const { loadOrcaClmmLivePools } = require('./utils/orcaClmmLivePools.js');


// Get atomic reserves and decimals in a consistent shape
function getPoolTokenInfo(pool) {
    const baseSym = sym(pool.baseToken?.symbol || pool.baseSymbol);
    const quoteSym = sym(pool.quoteToken?.symbol || pool.quoteSymbol);

    const baseDecimals = pool.baseDecimals ?? pool.baseToken?.decimals ?? 9;
    const quoteDecimals = pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6;

    const xReserveAtomic = D(pool.xReserve ?? pool.reserve_x_amount ?? pool.raw?.reserve_x_amount ?? 0);
    const yReserveAtomic = D(pool.yReserve ?? pool.reserve_y_amount ?? pool.raw?.reserve_y_amount ?? 0);

    return {
        baseSym,
        quoteSym,
        baseDecimals,
        quoteDecimals,
        xReserveAtomic,
        yReserveAtomic
    };
}

/**
 * detectPoolType - Detect pool type for math engine
 */
function detectPoolType(pool) {
    if (pool.poolType) {
        if (pool.poolType.toLowerCase().includes('clmm')) return 'clmm';
        if (pool.poolType.toLowerCase().includes('dlmm')) return 'dlmm';
        if (pool.poolType.toLowerCase().includes('cpmm')) return 'cpmm';
    }

    if (pool.dex === 'meteora') return 'dlmm';
    if (pool.dex === 'orca' && pool.poolType === 'CLMM') return 'clmm';
    if (pool.dex === 'raydium' && pool.poolType === 'CLMM') return 'clmm';

    return 'cpmm';
}

/**
 * convertPoolForMath - Convert pool data for math engine
 */
function convertPoolForMath(pool) {
    if (!pool) {
        throw new Error('Pool object is null or undefined');
    }

    // Extract real reserve values from the pool data (check multiple locations)
    let xReserve = pool.xReserve || pool.liquidityX || pool.reserve_x_amount || pool.raw?.reserve_x_amount || pool.baseToken?.reserve;
    let yReserve = pool.yReserve || pool.liquidityY || pool.reserve_y_amount || pool.raw?.reserve_y_amount || pool.quoteToken?.reserve;

    // If we still don't have reserves, check alternative field names
    if (!xReserve) {
        xReserve = pool.token_a_reserve || pool.tokenA?.reserve || pool.base_reserve;
    }
    if (!yReserve) {
        yReserve = pool.token_b_reserve || pool.tokenB?.reserve || pool.quote_reserve;
    }

    if (!xReserve || !yReserve || xReserve <= 0 || yReserve <= 0) {
        console.log(`❌ Missing or invalid reserves for pool ${pool.poolAddress || pool.id || pool.address || 'unknown'}`);
        console.log(`   xReserve: ${xReserve}, yReserve: ${yReserve}`);
        console.log(`   Available fields:`, Object.keys(pool));
        throw new Error(`Missing or invalid pool reserves: x=${xReserve}, y=${yReserve}`);
    }

    // CRITICAL FIX: Ensure correct decimals for well-known tokens
    let baseDecimals = pool.baseToken?.decimals || pool.baseDecimals || 9;
    let quoteDecimals = pool.quoteToken?.decimals || pool.quoteDecimals || 6;

    // Force correct decimals for known tokens
    const baseSymbol = (pool.baseToken?.symbol || pool.baseSymbol || '').toUpperCase();
    const quoteSymbol = (pool.quoteToken?.symbol || pool.quoteSymbol || '').toUpperCase();

    if (baseSymbol === 'SOL' || baseSymbol === 'WSOL') baseDecimals = 9;
    if (quoteSymbol === 'SOL' || quoteSymbol === 'WSOL') quoteDecimals = 9;
    if (baseSymbol === 'USDC') baseDecimals = 6;
    if (quoteSymbol === 'USDC') quoteDecimals = 6;

    // Calculate mid-price from reserves (for DLMM fallback)
    const xRes = new Decimal(xReserve);
    const yRes = new Decimal(yReserve);

    // Normalize reserves to calculate mid-price
    const xNorm = xRes.div(Math.pow(10, baseDecimals));
    const yNorm = yRes.div(Math.pow(10, quoteDecimals));
    const midPrice = xNorm.gt(0) ? yNorm.div(xNorm) : new Decimal(0);

    return {
        type: detectPoolType(pool),
        xReserve: xReserve,
        yReserve: yReserve,
        baseDecimals: baseDecimals,
        quoteDecimals: quoteDecimals,
        fee: pool.fee || pool.feePct || 0.003,
        // DLMM-specific fields
        bins: pool.bins || pool.dlmm?.bins || null,
        midPrice: midPrice.toNumber(),
        price: midPrice.toNumber(),
        liquidity: pool.liquidity?.tvl || pool.tvl || 0
    };
}
const poolManager = new PoolManager({
    strict: false,      // Allow pools with missing reserve data for live fetching
    logLevel: 'error'   // Only log errors, reduce noise
});

// Initialize enhanced reserve fetcher for live data with multiple RPC endpoints
const freshReserveFetcher = new EnhancedFreshReserveFetcher({
    maxRequestsPerMinute: 100,
    maxRetries: 2,
    retryDelay: 1000
});
const DISCOVER_RPC = false;
// Create batch fetcher for fast processing (30-60x faster!)
let batchReserveFetcher = null;

let batchFetcher = null;
function getBatchFetcher() {
    if (!batchFetcher) {
        batchFetcher = new EnhancedBatchReserveFetcher(
            freshReserveFetcher.getCurrentConnection()
        );
    }
    return batchFetcher;
}



// Exports
const DEFAULT_PAIR = process.env.DEFAULT_PAIR || 'SOL/USDC';
const defaultTestAmount = process.env.DEFAULT_TEST_AMOUNT || '10';
// Simple local pools cache
// At startup (once)
const registry = new PoolAddressRegistry({
    cachePath: './pool_registry_cache.json'
});
const registryLoaded = registry.loadFromCache();

// Fallback: if registry empty and a static pools file exists, load it for immediate use
let _poolsCache = null;
if (!registryLoaded || registry.getStats().totalPools === 0) {
    const staticPoolsPath = path.join(PROJECT_ROOT, 'output', 'static_pools_built.json');
    if (fs.existsSync(staticPoolsPath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(staticPoolsPath, 'utf8'));
            const poolsArr = Array.isArray(raw) ? raw : (raw.pools || []);
            // Basic validation via PoolManager to keep shape consistent
            const pm = new PoolManager({ strict: false, logLevel: 'error' });
            const processed = pm.processPools(poolsArr);
            _poolsCache = processed.valid;
            console.log(`📦 Loaded ${_poolsCache.length} pools from static_pools_built.json (registry empty)`);
        } catch (e) {
            console.log(`⚠️ Failed to load static pools fallback: ${e.message}`);
        }
    } else {
        console.log('⚠️ Registry empty and no static_pools_built.json found; pools cache remains empty');
    }
}

const registryStats = registry.getStats();
const activePools = _poolsCache ? _poolsCache.length : registryStats.totalPools;
console.log(`✅ Active pools available: ${activePools}`);
console.log(`   Registry pools: ${registryStats.totalPools}`);
console.log(`   Pairs: ${registryStats.pairs}`);
console.log(`   DEXes: ${registryStats.dexes || 0}`);

// Built-in pool selector (simple version)
function selectPoolsForPair(pools, pair, opts = {}) {
    console.log(`🔍 Built-in pool selector for pair: ${pair}`);

    const [baseSymbol, quoteSymbol] = pair.split('/');

    // Simple filtering - find pools that match the trading pair
    const matchingPools = pools.filter(pool => {
        const poolBase = pool.baseToken?.symbol || pool.baseSymbol || '';
        const poolQuote = pool.quoteToken?.symbol || pool.quoteSymbol || '';

        const matches = (poolBase === baseSymbol && poolQuote === quoteSymbol) ||
            (poolBase === quoteSymbol && poolQuote === baseSymbol);

        if (matches) {
            console.log(`  ✅ Found matching pool: ${pool.poolAddress} (${poolBase}/${poolQuote})`);
        }

        return matches;
    });

    console.log(`📊 Built-in selector found ${matchingPools.length} pools for ${pair}`);
    return matchingPools;
}

// Helper: safe base58-ish validation (keeps same filter logic you had)
function isValidBase58Address(address) {
    if (!address || typeof address !== 'string') return false;
    const base58Alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    if (address.length < 32 || address.length > 44) return false;
    for (let i = 0; i < address.length; i++) {
        if (base58Alphabet.indexOf(address[i]) === -1) return false;
    }
    return true;
}
// -------------------------
// Utilities: robust normalization and extraction
// -------------------------
function safeStr(v) { if (v === undefined || v === null) return ''; return String(v); }
function toDecimal(v) {
    try { return new Decimal(v); } catch (e) { return new Decimal(0); }
}

// Normalize possible reserve field names into numeric atomic values (strings or numbers)
function extractReserves(raw) {
    // raw may be a pool or raw._original or raw.raw
    if (!raw) return { xReserve: null, yReserve: null };

    // helper to try multiple keys
    function pick(...keys) {
        for (const k of keys) {
            if (raw[k] !== undefined && raw[k] !== null) return raw[k];
            const alt = raw._original && raw._original[k];
            if (alt !== undefined && alt !== null) return alt;
            if (raw.raw && raw.raw[k] !== undefined && raw.raw[k] !== null) return raw.raw[k];
            // nested names
            if (raw.raw && raw.raw.reserve_x_amount && k === 'reserve_x_amount') return raw.raw.reserve_x_amount;
        }
        return undefined;
    }

    // common names
    const candidates = {
        xReserve: pick('xReserve', 'reserve_x_amount', 'reserve_x', 'reserveX', 'liquidityX', 'reserve_x_amount_true'),
        yReserve: pick('yReserve', 'reserve_y_amount', 'reserve_y', 'reserveY', 'liquidityY', 'reserve_y_amount_true'),
        // try raw.nested structures
        rawX: raw.raw && (raw.raw.reserve_x_amount || raw.raw.reserve_x),
        rawY: raw.raw && (raw.raw.reserve_y_amount || raw.raw.reserve_y)
    };

    // Accept numbers or numeric strings, otherwise undefined
    const x = candidates.xReserve ?? candidates.rawX;
    const y = candidates.yReserve ?? candidates.rawY;

    return { xReserve: x, yReserve: y };
}

function normalizePool(raw) {
    // Raw may already be normalized; this tries to produce a pool object with fields the engine expects.
    const xform = {};

    // Identity fields
    xform.id = raw.id || raw.poolAddress || raw.address || raw._original?.id || null;
    xform.poolAddress = xform.id;
    xform.dex = raw.dex || raw._original?.dex || raw._original?.raw?.dex || raw.program || 'unknown';
    xform.poolType = (raw.poolType || raw.type || raw._original?.poolType || '').toString().toLowerCase();

    // tokens
    xform.baseToken = {
        mint: raw.baseToken?.mint || raw.raw?.mint_x || raw._original?.raw?.mint_x || raw.baseMint || raw.mint_x || null,
        symbol: raw.baseToken?.symbol || raw._original?.baseSymbol || raw.raw?.baseSymbol || raw.baseSymbol || raw.baseToken?.symbol || '',
        decimals: raw.baseDecimals ?? raw.baseToken?.decimals ?? raw.priceCalculation?.baseDecimals ?? (raw._original && raw._original.baseDecimals) ?? (raw.base ? raw.base.decimals : undefined)
    };
    xform.quoteToken = {
        mint: raw.quoteToken?.mint || raw.raw?.mint_y || raw._original?.raw?.mint_y || raw.quoteMint || raw.mint_y || null,
        symbol: raw.quoteToken?.symbol || raw._original?.quoteSymbol || raw.raw?.quoteSymbol || raw.quoteSymbol || raw.quoteToken?.symbol || '',
        decimals: raw.quoteDecimals ?? raw.quoteToken?.decimals ?? raw.priceCalculation?.quoteDecimals ?? (raw._original && raw._original.quoteDecimals) ?? (raw.quote ? raw.quote.decimals : undefined)
    };

    // ensure decimals for known tokens
    const baseSym = (xform.baseToken.symbol || '').toString().toUpperCase();
    const quoteSym = (xform.quoteToken.symbol || '').toString().toUpperCase();
    if (baseSym === 'SOL' || baseSym === 'WSOL') xform.baseToken.decimals = 9;
    if (quoteSym === 'SOL' || quoteSym === 'WSOL') xform.quoteToken.decimals = 9;
    if (baseSym === 'USDC') xform.baseToken.decimals = 6;
    if (quoteSym === 'USDC') xform.quoteToken.decimals = 6;

    if (xform.baseToken.decimals === undefined || xform.baseToken.decimals === null) xform.baseToken.decimals = 9;
    if (xform.quoteToken.decimals === undefined || xform.quoteToken.decimals === null) xform.quoteToken.decimals = 6;

    xform.baseDecimals = xform.baseToken.decimals;
    xform.quoteDecimals = xform.quoteToken.decimals;

    // reserves and liquidity
    const { xReserve, yReserve } = extractReserves(raw);
    xform.xReserve = xReserve ?? raw.xReserve ?? raw.reserve_x_amount ?? raw._original?.reserve_x_amount ?? null;
    xform.yReserve = yReserve ?? raw.yReserve ?? raw.reserve_y_amount ?? raw._original?.reserve_y_amount ?? null;
    xform.liquidity = raw.liquidity ?? raw.tvl ?? raw._original?.tvl ?? raw._original?.liquidity ?? 0;

    // numeric conversions: keep atomic values as strings or numbers – do not coerce to human here
    xform.midPrice = raw.realPriceFromReserves ?? raw.priceCalculation?.realPrice ?? raw.midPrice ?? raw._original?.priceCalculation?.realPrice ?? 0;
    xform.fee = raw.fee ?? raw.feePct ?? raw._original?.raw?.base_fee_percentage ?? raw._original?.base_fee_percentage ?? 0;

    // additional
    xform.bins = raw.bins || raw.dlmm?.bins || raw._original?.bins || null;
    xform.clmm = raw.clmm || raw._original?.clmm || null;
    xform._original = raw;

    return xform;
}

// Load pools local JSON and normalize structure
async function loadPoolsLocal() {
    if (_poolsCache && _poolsCache.length) {
        return _poolsCache;
    }
    // If we can fetch live pools via arbFlowLoader and live enrich is desired, do that once
    if (loadAllLivePools && !process.env.DISABLE_LIVE_ENRICH) {
        try {
            const livePools = await loadAllLivePools();
            if (Array.isArray(livePools) && livePools.length) {
                const pm = new PoolManager({ strict: false, logLevel: 'error' });
                const processed = pm.processPools(livePools);
                _poolsCache = processed.valid;
                console.log(`Loaded ${_poolsCache.length} pools from live loaders`);
                if (_poolsCache.length) return _poolsCache;
            }
        } catch (e) {
            console.warn('arbFlow: live load failed, falling back to static', e && e.message);
        }
    }

    // Aggregate pools from multiple local sources
    const candidates = [];
    const pm = new PoolManager({ strict: false, logLevel: 'error' });

    // Build source priority. If USE_POOLS_FIXED is set, try pools_fixed first to pull in Orca/Raydium.
    const sources = process.env.USE_POOLS_FIXED
        ? [
            path.join(PROJECT_ROOT, 'output', 'pools_fixed.json'),
            path.join(PROJECT_ROOT, 'output', 'pool_registry_cache.json'),
            path.join(PROJECT_ROOT, 'output', 'static_pools_built.json'),
            path.join(PROJECT_ROOT, 'output', 'reserves_pools.json'),
            path.join(PROJECT_ROOT, 'output', 'FINAL_reserves_pool_array.json'),
        ]
        : [
            path.join(PROJECT_ROOT, 'output', 'static_pools_built.json'),
            path.join(PROJECT_ROOT, 'output', 'pools_fixed.json'),
            path.join(PROJECT_ROOT, 'output', 'pool_registry_cache.json'),
            path.join(PROJECT_ROOT, 'output', 'reserves_pools.json'),
            path.join(PROJECT_ROOT, 'output', 'FINAL_reserves_pool_array.json'),
        ];

    for (const src of sources) {
        if (!fs.existsSync(src)) continue;
        try {
            const raw = JSON.parse(fs.readFileSync(src, 'utf8'));
            const arr = Array.isArray(raw) ? raw : (raw.pools || []);
            const processed = pm.processPools(arr);
            candidates.push(...processed.valid);
        } catch (e) {
            console.warn(`arbFlow: failed to load ${src}:`, e && e.message);
        }
    }

    // Deduplicate by poolAddress
    const byAddr = new Map();
    for (const p of candidates) {
        if (!p || !p.poolAddress) continue;
        byAddr.set(p.poolAddress, p);
    }

    _poolsCache = Array.from(byAddr.values());
    return _poolsCache;
}

// Simulate a single hop with metrics (amounts atomic in)
async function simulateHopWithMetrics(pool, inputSymbol, amountAtomic) {
    const inSym = sym(inputSymbol);

    let workingPool = pool;

    const skipHopEnrich = process.env.DISABLE_LIVE_ENRICH || process.env.SKIP_HOP_ENRICH;
    const maxAgeMs = parseInt(process.env.MAX_RESERVE_AGE_MS || '60000', 10);
    const isFresh = (p) => p && p._freshTimestamp && (Date.now() - p._freshTimestamp) <= maxAgeMs;

    // If we already have live/loader reserves or skipping hop-enrich, reuse them
    if ((skipHopEnrich || pool._reserveSource === 'live' || pool._reserveSource === 'loaderSDK') && isFresh(workingPool)) {
        if (!workingPool.xReserve || !workingPool.yReserve) {
            throw new Error(`simulateHopWithMetrics: missing reserves for ${pool.poolAddress || 'unknown'}`);
        }
    } else {
        const fresh = await enrichPoolWithFreshReserves(pool);
        if (fresh && fresh.xReserve && fresh.yReserve) {
            workingPool = fresh;
        } else {
            throw new Error(`simulateHopWithMetrics: no fresh reserves for ${pool.poolAddress || 'unknown'}`);
        }
    }

    // Orient pool so that input is base
    const oriented = buildOrientedPoolForInput(workingPool, inSym);

    // Process swap (processor.processSwap expects atomic input)
    const { result, dyAtomic, dyHuman } = await processLegLocal(oriented, amountAtomic);

    // Compute cost/slippage breakdown using oriented pool
    let breakdown = null;
    try {
        breakdown = await processor.computeTotalCostTokenOut(oriented, amountAtomic.toString(), { returnBreakdown: true });
    } catch (e) {
        // ignore compute failure; proceed with sim result
    }

    const outSymbol = sym(oriented.quoteToken?.symbol || '');
    const inHuman = new Decimal(amountAtomic).div(Decimal.pow(10, oriented.baseDecimals));

    const hop = {
        poolAddress: pool.poolAddress || pool.id || pool.address || 'unknown',
        dex: pool.dex || 'unknown',
        poolType: pool.poolType || pool.type || 'cpmm',
        tokenInSymbol: inSym,
        tokenOutSymbol: outSymbol,
        amountInAtomic: new Decimal(amountAtomic),
        amountInHuman: inHuman,
        amountOutAtomic: dyAtomic,
        amountOutHuman: dyHuman,
        midPrice: result.midPrice,
        execPrice: result.executionPrice,
        priceImpact: result.priceImpact,
        feePaidHuman: result.feePaid,
        costBreakdown: breakdown && breakdown.breakdown ? breakdown.breakdown : null
    };

    if (process.env.ARB_DEBUG_HOPS) {
        console.log(`  hop ${inSym}->${outSymbol} pool=${hop.poolAddress} dex=${hop.dex}`);
        console.log(`    inHuman=${hop.amountInHuman.toString()} outHuman=${hop.amountOutHuman.toString()} fee=${hop.feePaidHuman.toString()} impact=${hop.priceImpact.toString()}`);
        if (hop.costBreakdown) {
            console.log(`    breakdown:`, hop.costBreakdown);
        }
    }

    return hop;
}

// NEW safe usage: call computeTotalCostTokenOut and use its structured return - RESTORED
async function calculateTotalCostUSDC(solPool, usdcPool, inputLamports, step1OutputAtomic) {
    let totalCostUSDCHuman = new Decimal(0);
    try {
        if (processor && typeof processor.computeTotalCostTokenOut === 'function') {
            const step1CostObj = await processor.computeTotalCostTokenOut(solPool, inputLamports.toString(), { returnBreakdown: true }).catch(() => null);
            const step2CostObj = await processor.computeTotalCostTokenOut(usdcPool, step1OutputAtomic.toString(), { returnBreakdown: true }).catch(() => null);

            // step2CostObj.totalCostTokenOutHuman already in USDC human units (because computeTotalCostTokenOut uses pool.quoteDecimals)
            if (step2CostObj && step2CostObj.totalCostTokenOutHuman !== undefined) {
                totalCostUSDCHuman = new Decimal(step2CostObj.totalCostTokenOutHuman);
            } else {
                totalCostUSDCHuman = new Decimal(0);
            }
            console.log(`   Total estimated cost in USDC: ${totalCostUSDCHuman.toString()}`);
            console.log('     Step 1 cost breakdown:', step1CostObj ? step1CostObj.breakdown : 'N/A');
            console.log('     Step 2 cost breakdown:', step2CostObj ? step2CostObj.breakdown : 'N/A');
        }
    } catch (e) {
        totalCostUSDCHuman = new Decimal(0);
    }
    return totalCostUSDCHuman;
}

// Utility: determine pool token mints and decimals
function poolTokenInfo(p) {
    const base = p.baseToken?.mint || p.baseMint || '';
    const quote = p.quoteToken?.mint || p.quoteMint || '';
    const baseDecimals = p.baseDecimals ?? p.baseToken?.decimals ?? 9;
    const quoteDecimals = p.quoteDecimals ?? p.quoteToken?.decimals ?? 6;
    return { base: String(base), quote: String(quote), baseDecimals, quoteDecimals };
}

function buildOrientedPool(poolForSim, direction /* 'base_to_quote' | 'quote_to_base' */) {
    if (!poolForSim) throw new Error('buildOrientedPool: missing poolForSim');

    if (direction === 'base_to_quote') {
        return {
            type: poolForSim.type || poolForSim.poolType || 'cpmm',
            xReserve: poolForSim.xReserve,
            yReserve: poolForSim.yReserve,
            baseDecimals: poolForSim.baseDecimals ?? poolForSim.baseToken?.decimals ?? 9,
            quoteDecimals: poolForSim.quoteDecimals ?? poolForSim.quoteToken?.decimals ?? 6,
            fee: poolForSim.fee ?? 0,
            bins: poolForSim.bins,
            clmm: poolForSim.clmm,
            _original: poolForSim._original ?? poolForSim
        };
    } else {
        // flipped orientation: X = quote, Y = base
        return {
            type: poolForSim.type || poolForSim.poolType || 'cpmm',
            xReserve: poolForSim.yReserve,
            yReserve: poolForSim.xReserve,
            baseDecimals: poolForSim.quoteDecimals ?? poolForSim.quoteToken?.decimals ?? 6,
            quoteDecimals: poolForSim.baseDecimals ?? poolForSim.baseToken?.decimals ?? 9,
            fee: poolForSim.fee ?? 0,
            bins: poolForSim.bins,
            clmm: poolForSim.clmm,
            _original: poolForSim._original ?? poolForSim
        };
    }
}


/**
 * ✅ UPDATED: Uses validated pools from PoolManager
 */
async function getPoolsForPair(pair = DEFAULT_PAIR) {
    const allPools = await loadPoolsLocal();

    if (!pair) return allPools;

    const [b, q] = pair.split('/').map(s => s && s.trim().toUpperCase());

    return allPools.filter(p => {
        // ✅ Safe to access these fields - PoolManager guarantees they exist
        const base = (p.baseToken.symbol || '').toUpperCase();
        const quote = (p.quoteToken.symbol || '').toUpperCase();
        return (!b || base === b) && (!q || quote === q);
    });
}
function getCostLogSummary() {
    const allLogs = processor.getCostLogs();
    if (processor.getCostLogs && processor.getCostLogsSummary && processor.clearCostLogs) {
        console.log(processor.getCostLogsSummary());
        processor.clearCostLogs();
    } else {
        console.log('Cost log helpers not available in processor');
    }
}
// helper: safe conversion atomic->human and human->atomic
function atomicToHuman(atomic, decimals) {
    return toDecimal(atomic).div(Decimal.pow(10, decimals));
}
function humanToAtomic(human, decimals) {
    return toDecimal(human).mul(Decimal.pow(10, decimals));
}


/**
 * ✅ UPDATED: Safer execution with validated pools
 */
async function executeArb({ connection, payer, route, amount, opts = {} } = {}) {
    if (!route || !Array.isArray(route) || route.length === 0) {
        return { status: 'error', message: 'No valid route provided' };
    }

    // Validate all pools in route
    const invalidPools = route.filter(hop => !hop.pool || !hop.pool._original);
    if (invalidPools.length > 0) {
        return {
            status: 'error',
            message: `Route contains ${invalidPools.length} unvalidated pools`
        };
    }

    const best = route[0];
    const loanMint = opts.loanMint || (best.pool && best.pool.baseMint) || null;
    const loanAmount = opts.loanAmount || opts.amount || defaultTestAmount;

    if (flashloanSwaps && typeof flashloanSwaps.kaminoFlashloanBuilder === 'function') {
        const buildSwapIx =
            (flashloanSwaps && flashloanSwaps.buildSwapIxForPool) ||
            (swapExecutor && swapExecutor.buildSwapIxForPool) ||
            null;

        if (!buildSwapIx) {
            return { status: 'error', message: 'No buildSwapIxForPool available' };
        }

        const callbackIxs = [];
        for (const hop of (route || [])) {
            const ixOrArray = await buildSwapIx(hop, loanAmount, payer.publicKey, { connection });
            if (Array.isArray(ixOrArray)) callbackIxs.push(...ixOrArray);
            else callbackIxs.push(ixOrArray);
        }

        try {
            const kaminoIx = await flashloanSwaps.kaminoFlashloanBuilder({
                connection,
                kaminoProgramId: opts.kaminoProgramId || process.env.KAMINO_LENDING_PROGRAM_ID,
                borrowerProgramId: opts.borrowerProgramId || process.env.BORROWER_PROGRAM_ID,
                loanMint,
                loanAmount,
                callbackIxs,
                payer
            });

            return { status: 'ready', kaminoInstruction: kaminoIx, callbackIxs, best };
        } catch (e) {
            return { status: 'error', message: e.message || String(e) };
        }
    }

    if (swapExecutor && typeof swapExecutor.executeRoute === 'function') {
        try {
            const result = await swapExecutor.executeRoute({
                connection,
                payer,
                route,
                dx: loanAmount,
                engine: quoteEngineAdapter
            });
            return { status: 'sent', result };
        } catch (e) {
            return { status: 'error', message: e.message || String(e) };
        }
    }

    return { status: 'simulated', best, message: 'No executor present' };
}

/**
 * ✅ UPDATED: All pools are pre-validated, safe to process
 */
async function findBestForPair({ connection, pair = DEFAULT_PAIR, amount = defaultTestAmount, opts = {} } = {}) {
    // Get validated pools
    const cachedPools = await loadPoolsLocal();

    console.log(`\n=== Finding best opportunity among ${cachedPools.length} pools ===`);

    // Enrich pools with fresh live reserves (no stale data!)
    console.log(`🔄 Enriching ${cachedPools.length} pools with fresh live reserves...`);
    const pools = await batchEnrichPoolsWithFreshReserves(cachedPools, connection);

    const freshCount = pools.filter(p => p._reserveSource === 'live').length;
    console.log(`✅ ${freshCount}/${pools.length} pools enriched with fresh data`);

    // Generate routes
    let routes = [];
    if (typeof arbRouteBuilder === 'function') {
        routes = arbRouteBuilder(pools, { maxHops: 3, preferTriangular: true });
    } else if (typeof generateRoutes === 'function') {
        routes = generateRoutes(pools, 3);
    } else {
        routes = pools.map(p => ({ pools, orientedPools: [p] }));
    }

    // Quote each pool
    const quotes = [];
    let successCount = 0;
    let failCount = 0;

    for (const pool of pools) {
        try {
            console.log(`\n⚡ Fast batch enriching ${pools.length} pools...\n`);
            const fetcher = getBatchFetcher();
            const dexList = [...new Set(pools.map(p => p.dex).filter(Boolean))];
            await fetcher.preloadDexData(dexList);
            const enrichedPools = await fetcher.batchEnrichPools(pools);
            fetcher.printStats();
        } catch (err) {
            console.warn(`⚠️  Quote failed for ${pool.poolAddress} (${pool.poolType}): ${err.message}`);
            quotes.push({ pool, quote: null, error: err.message });
            failCount++;
        }
    }

    console.log(`Quotes: ${successCount} success, ${failCount} failed`);

    // Evaluate pools
    const evaluated = flashEvaluator
        ? flashEvaluator.evaluatePools({
            pools,
            quotes: quotes.map(q => q.quote),
            computeTotalCostTokenOut: (pool, amt) => {
                // Safe to use - pool fields guaranteed by PoolManager
                const baseDecimals = pool.baseDecimals;
                const quoteDecimals = pool.quoteDecimals;

                const dxAtomic = new Decimal(amt);
                const dxHuman = dxAtomic.div(Decimal.pow(10, baseDecimals));

                const midPrice = new Decimal(pool.midPrice || 0);
                const feeRate = new Decimal(pool.fee || 0);

                return feeRate.mul(dxHuman).mul(midPrice);
            },
            referencePriceFn: quoteEngineAdapter && quoteEngineAdapter.getReferencePrice
                ? quoteEngineAdapter.getReferencePrice
                : async ({ pool }) => pool.midPrice || 0
        })
        : quotes
            .filter(q => q.quote && !q.error)
            .map(({ pool, quote }) => ({
                pool: pool,
                quote: quote,
                totalCostTokenOut: new Decimal(0),
                executionPrice: quote.executionPrice,
                midPrice: quote.midPrice,
                priceImpact: quote.priceImpact,
                liquidityScore: 0,
                expectedProfitToken: 0
            }));

    // Built-in simple pool selection - select the one with best price difference
    const selected = evaluated.length > 0 ? evaluated.reduce((best, current) => {
        const currentPriceDiff = current.priceDiffPct || new Decimal(0);
        const bestPriceDiff = best.priceDiffPct || new Decimal(0);
        return currentPriceDiff.gt(bestPriceDiff) ? current : best;
    }) : null;

    if (selected) {
        console.log(`\n✅ Best pool selected by built-in selector:`);
        console.log(`   Pool: ${selected.pool.poolAddress}`);
        console.log(`   Type: ${selected.pool.poolType}`);
        console.log(`   DEX: ${selected.pool.dex}`);
        console.log(`   Pair: ${selected.pool.baseToken.symbol}/${selected.pool.quoteToken.symbol}`);
        console.log(`   Mid Price: ${selected.midPrice}`);
        console.log(`   Impact: ${new Decimal(selected.priceImpact || 0).mul(100).toFixed(4)}%`);
        console.log(`   Score: ${selected.score?.toFixed(6)}`);
        console.log(`   Price Diff: ${(selected.priceDiffPct || new Decimal(0)).mul(100).toFixed(4)}%`);
        console.log(`   Total Cost: ${selected.totalCostTokenOut}`);

        if (selected._metrics) {
            console.log(`   Metrics: PriceDiff=${selected._metrics.priceDiffPct.mul(100).toFixed(4)}%, Cost=${selected._metrics.costNorm.toFixed(4)}, Liquidity=${selected._metrics.liquidityNorm.toFixed(4)}`);
        }
    } else {
        console.log(`\n❌ No suitable pool found by built-in selector`);
        console.log(`   Evaluated ${evaluated.length} pools, none met the criteria`);
    }

    return selected;
}

// ===== REPLACEMENT: processLegLocal =====
// Accepts 'pool' normalized (with baseDecimals / quoteDecimals) and dxAtomic (Decimal or numeric string) in atomic units.
// Returns { result, dyAtomic (Decimal), dyHuman (Decimal) }.
async function processLegLocal(pool, dxAtomic) {
    if (!pool) throw new Error('processLegLocal: missing pool');
    // Ensure decimals exist
    const quoteDecimals = pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6;
    const baseDecimals = pool.baseDecimals ?? pool.baseToken?.decimals ?? 9;

    // Pass atomic to processor (processor.processSwap expects atomic input, per your processor.js)
    // ...and it returns 'dy' in HUMAN units.
    const dxAtomicStr = typeof dxAtomic === 'string' ? dxAtomic : dxAtomic.toString();

    let sim;
    try {
        sim = processor.processSwap({
            pool,
            dx: dxAtomicStr,
            opts: { feeRate: pool.fee ?? 0, omitDenorm: false }
        });
    } catch (err) {
        throw new Error(`processLegLocal: processor.processSwap error: ${err && err.message ? err.message : String(err)}`);
    }

    if (!sim || typeof sim.dy === 'undefined') {
        throw new Error(`processLegLocal: invalid sim result for pool ${pool.poolAddress || pool.id || ''}`);
    }

    // sim.dy is HUMAN units (Decimal/string/number). Convert to Decimal.
    const dyHuman = new Decimal(sim.dy);
    // Convert human -> atomic for the quote token of this pool.
    const dyAtomic = dyHuman.mul(Decimal.pow(10, quoteDecimals)).floor();

    // Attach debugging-friendly fields
    const result = {
        dyHuman,
        dyAtomic,
        executionPrice: new Decimal(sim.executionPrice || sim.execPrice || 0),
        midPrice: new Decimal(sim.midPrice || 0),
        feePaid: new Decimal(sim.feePaid || 0),
        priceImpact: new Decimal(sim.priceImpact || 0),
        raw: sim
    };

    return { result, dyAtomic, dyHuman };
}

// ===== REPLACEMENT: executeArbRoute =====
// Execute an oriented route (array of { pool, ... }) given inputAtomic (Decimal/string).
// Returns full hop-by-hop outputs with atomic/human values.
async function executeArbRoute(route, inputAtomic) {
    if (!Array.isArray(route) || route.length === 0) {
        throw new Error('executeArbRoute: route must be non-empty array');
    }

    let amountAtomic = new Decimal(inputAtomic);
    const hops = [];

    for (let i = 0; i < route.length; i++) {
        const hop = route[i];
        if (!hop || !hop.pool) throw new Error(`executeArbRoute: missing pool at hop ${i}`);

        // Ensure pool is normalized for processor: build oriented pool if hop.direction exists, else assume pool as-is.
        // If your route entries already contain orientedPool shaped for processor, use that.
        const orientedPool = hop.orientedPool || buildOrientedPool(hop.pool, hop.direction || 'base_to_quote');

        // processLegLocal expects orientedPool with baseDecimals/quoteDecimals etc.
        const { result, dyAtomic, dyHuman } = await processLegLocal(orientedPool, amountAtomic);

        hops.push({
            hop: i + 1,
            poolAddress: hop.pool.poolAddress || hop.pool.id || hop.pool.poolId || null,
            dex: hop.pool.dex || hop.pool._original?.dex || hop.pool._original?.raw?.dex || 'unknown',
            inputAtomic: amountAtomic.toString(),
            inputHuman: amountAtomic.div(Decimal.pow(10, orientedPool.baseDecimals)).toString(),
            outputAtomic: dyAtomic.toString(),
            outputHuman: dyHuman.toString(),
            midPrice: result.midPrice.toString(),
            execPrice: result.executionPrice.toString(),
            priceImpact: result.priceImpact.toString(),
            feePaid: result.feePaid.toString()
        });

        // Set next hop amount (atomic)
        amountAtomic = new Decimal(dyAtomic);
    }

    const profitAtomic = amountAtomic.minus(new Decimal(inputAtomic));
    const profitPct = profitAtomic.div(new Decimal(inputAtomic)).mul(100);

    return {
        startAtomic: new Decimal(inputAtomic).toString(),
        finalAtomic: amountAtomic.toString(),
        hops,
        profitAtomic: profitAtomic.toString(),
        profitPct: profitPct.toString()
    };
}
/**
 * ✅ NEW: Get PoolManager stats for monitoring
 */
function getPoolManagerStats() {
    return poolManager.getStats();
}

/**
 * ✅ NEW: Validate a single pool on-demand
 */
function validatePool(rawPool) {
    return poolManager.processPool(rawPool);
}

// ====================================
// FRESH RESERVE ENRICHMENT 
// ====================================

/**
 * FAST BATCH ENRICHMENT - Enriches ALL pools at once (30-60x faster)
 */

async function batchEnrichPoolsWithFreshReserves(pools, connection = null) {
    console.log('\n╔════════════════════════════════════════════════════════════════╗');
    console.log('║   ⚡ FAST Batch Reserve Enrichment                            ║');
    console.log('╚════════════════════════════════════════════════════════════════╝\n');
    // normalize input
    if (pools && !Array.isArray(pools) && typeof pools === 'object') {
        pools = Array.isArray(pools.pools) ? pools.pools : Array.isArray(pools.data) ? pools.data : [];
    }
    if (!Array.isArray(pools)) {
        console.log('🔄 Batch enrich skipped: no pools provided');
        return [];
    }

    const start = Date.now();

    try {
        const fetcher = getBatchFetcher();

        // Get unique DEX list
        const dexList = [...new Set(pools.map(p => p.dex).filter(Boolean))];
        console.log(`📊 DEXes to fetch: ${dexList.join(', ')}\n`);

        // Pre-load all DEX data (one-time, 5-10 seconds)
        await fetcher.preloadDexData(dexList);

        // Batch enrich (fast, 1-2 seconds)
        const enrichedPools = await fetcher.batchEnrichPools(pools);

        // Show stats
        fetcher.printStats();

        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        const successCount = enrichedPools.filter(p => p._enriched).length;

        console.log(`\n✅ Batch enrichment complete in ${elapsed}s`);
        console.log(`   Success: ${successCount}/${pools.length} pools\n`);



        if (!Array.isArray(pools)) {
            console.log('🔄 Batch enrich skipped: no pools provided');
            return [];
        }

        // Optional: fast SDK loader (loaderSDK) if enabled
        if (loaderSDK && process.env.USE_LOADER_SDK) {
            console.log('🔄 Using loaderSDK to fetch reserves...');
            const conn = connection || freshReserveFetcher.getCurrentConnection();
            const results = await Promise.allSettled(
                pools.map(p => loaderSDK.loadPool({ connection: conn, poolAddress: p.poolAddress || p.id || p.address }))
            );

            const byAddr = new Map();
            results.forEach((r, idx) => {
                const addr = pools[idx].poolAddress || pools[idx].id || pools[idx].address;
                if (r.status === 'fulfilled' && r.value) {
                    byAddr.set(addr, r.value);
                }
            });

            const merged = pools.map(p => {
                const addr = p.poolAddress || p.id || p.address;
                const fetched = byAddr.get(addr);
                if (!fetched) return p;
                // Overlay reserves/fee/sqrtPrice/tick; keep token metadata from original pool
                const over = { ...p };
                if (fetched.xReserve) {
                    over.xReserve = fetched.xReserve.toString();
                    over.liquidityX = over.xReserve;
                }
                if (fetched.yReserve) {
                    over.yReserve = fetched.yReserve.toString();
                    over.liquidityY = over.yReserve;
                }
                if (fetched.feePct || fetched.fee) {
                    over.fee = fetched.feePct || fetched.fee;
                }
                if (fetched.sqrtPriceCurrent) over.sqrtPrice = fetched.sqrtPriceCurrent;
                if (fetched.tickCurrent) over.tick = fetched.tickCurrent;
                over._reserveSource = 'loaderSDK';
                over._freshTimestamp = Date.now();
                return over;
            });

            console.log(`✅ loaderSDK merged reserves for ${byAddr.size}/${pools.length} pools`);
            return merged;
        }

        // Optional one-shot DEX API fetcher (Raydium/Orca/Meteora) to compare results
        if (dexReserveFetcher && process.env.USE_DEX_FETCHER) {
            console.log('🔄 Using dexReserveFetcher (API) to update reserves...');
            try {
                const freshReserves = await dexReserveFetcher.fetchAllReserves(pools);
                const { updated, stale } = dexReserveFetcher.updatePoolsWithFreshReserves(pools, freshReserves);
                console.log(`✅ dexReserveFetcher updated ${updated.length} pools, ${stale.length} stale`);
                // Keep both updated and stale so we don't drop pools; downstream can still attempt per-pool enrichment if desired.
                return updated.concat(stale);
            } catch (err) {
                console.warn('dexReserveFetcher failed:', err && err.message ? err.message : err);
            }
        }

        console.log(`\n⚡ Fast batch enriching ${pools.length} pools...`);

        // Use FAST batch enrichment (30-60x faster!)

        const failedCount = enrichedPools.length - successCount;

        console.log(`✅ Enrichment done: ${successCount} success, ${failedCount} failed/skipped (kept originals on fail)\n`);
        return enrichedPools;

    } catch (err) {
        console.error('❌ Batch enrichment failed:', err.message);
        console.log('⚠️  Falling back to original pools (no enrichment)\n');
        return pools;
    }
}
// Orient pool so that pool.base token is ALWAYS the input token for processSwap
function buildOrientedPoolForInput(pool, inputSymbol) {
    const info = poolTokenInfo(pool);
    const inSym = sym(inputSymbol);

    // Canonical direction: base -> quote (x -> y)
    if (inSym === info.baseSym) {
        return {
            type: pool.poolType || pool.type || 'cpmm',
            xReserve: info.xReserveAtomic.toString(),
            yReserve: info.yReserveAtomic.toString(),
            baseDecimals: info.baseDecimals,
            quoteDecimals: info.quoteDecimals,
            fee: pool.fee ?? pool.feePct ?? 0,
            baseToken: { symbol: info.baseSym, decimals: info.baseDecimals },
            quoteToken: { symbol: info.quoteSym, decimals: info.quoteDecimals },
            _original: pool
        };
    }

    // Reverse direction: quote -> base, so flip x/y and decimals
    if (inSym === info.quoteSym) {
        return {
            type: pool.poolType || pool.type || 'cpmm',
            xReserve: info.yReserveAtomic.toString(),
            yReserve: info.xReserveAtomic.toString(),
            baseDecimals: info.quoteDecimals,
            quoteDecimals: info.baseDecimals,
            fee: pool.fee ?? pool.feePct ?? 0,
            baseToken: { symbol: info.quoteSym, decimals: info.quoteDecimals },
            quoteToken: { symbol: info.baseSym, decimals: info.baseDecimals },
            _original: pool
        };
    }

    throw new Error(`buildOrientedPoolForInput: pool ${pool.poolAddress || pool.id || 'unknown'} does not contain token ${inSym}`);
}


/**
 * Find triangular arbitrage loops:
 *   SOL -> TOKEN -> USDC -> SOL
 *
 * @param {Array} poolsArg - optional; if omitted, will call loadPoolsLocal()
 * @param {Object} opts:
 *   - inputSOL: starting amount in SOL (human units), default 10
 *   - maxResults: how many best routes to return
 *
 * @returns {Array} sorted by netProfitSOL descending
 */
async function findTriangularArbitrage_SOL_TOKEN_USDC_SOL(poolsArg, opts = {}) {
    const inputSOL = opts.inputSOL != null ? Number(opts.inputSOL) : 10;
    const maxResults = opts.maxResults != null ? opts.maxResults : 10;

    const pools = Array.isArray(poolsArg) ? poolsArg : await loadPoolsLocal();
    if (!pools || pools.length === 0) {
        console.log('findTriangularArbitrage: no pools available');
        return [];
    }

    console.log(`🔍 Triangular scan: SOL → TOKEN → USDC → SOL over ${pools.length} pools`);

    // Build index: pairKey = "A|B" (sorted symbols) -> [pools...]
    const byPair = new Map();

    for (const p of pools) {
        const base = sym(p.baseToken?.symbol || p.baseSymbol);
        const quote = sym(p.quoteToken?.symbol || p.quoteSymbol);
        if (!base || !quote) continue;

        const key = [base, quote].sort().join('|');
        if (!byPair.has(key)) byPair.set(key, []);
        byPair.get(key).push(p);
    }

    // Set of candidate middle tokens X having SOL-X and X-USDC pools
    const candidateTokens = new Set();
    const allSymbols = new Set();

    for (const p of pools) {
        const base = sym(p.baseToken?.symbol || p.baseSymbol);
        const quote = sym(p.quoteToken?.symbol || p.quoteSymbol);
        if (base) allSymbols.add(base);
        if (quote) allSymbols.add(quote);
    }

    for (const tok of allSymbols) {
        if (tok === 'SOL' || tok === 'WSOL' || tok === 'USDC') continue;

        const solKey = ['SOL', tok].sort().join('|');
        const usdcKey = [tok, 'USDC'].sort().join('|');
        const solUsdcKey = ['SOL', 'USDC'].sort().join('|');

        if (byPair.has(solKey) && byPair.has(usdcKey) && byPair.has(solUsdcKey)) {
            candidateTokens.add(tok);
        }
    }

    console.log(`🔎 Candidate intermediate tokens: ${Array.from(candidateTokens).join(', ') || '(none)'}`);

    const startDecimals = 9; // SOL decimals
    const inputAtomic = D(inputSOL).mul(D(10).pow(startDecimals)).floor();

    const results = [];

    // For each token X with SOL-X, X-USDC, USDC-SOL pools, simulate all combinations
    for (const tok of candidateTokens) {
        const solXKey = ['SOL', tok].sort().join('|');
        const xUsdcKey = [tok, 'USDC'].sort().join('|');
        const solUsdcKey = ['SOL', 'USDC'].sort().join('|');

        const solXPools = byPair.get(solXKey) || [];
        const xUsdcPools = byPair.get(xUsdcKey) || [];
        const solUsdcPools = byPair.get(solUsdcKey) || [];

        for (const p1 of solXPools) {
            for (const p2 of xUsdcPools) {
                for (const p3 of solUsdcPools) {
                    try {
                        // Leg 1: SOL -> X
                        const leg1 = await simulateHopWithMetrics(p1, 'SOL', inputAtomic);
                        if (leg1.amountOutAtomic.lte(0)) continue;

                        // Leg 2: X -> USDC
                        const leg2 = await simulateHopWithMetrics(p2, tok, leg1.amountOutAtomic);
                        if (leg2.tokenOutSymbol !== 'USDC' || leg2.amountOutAtomic.lte(0)) continue;

                        // Leg 3: USDC -> SOL
                        const leg3 = await simulateHopWithMetrics(p3, 'USDC', leg2.amountOutAtomic);
                        if (leg3.tokenOutSymbol !== 'SOL' && leg3.tokenOutSymbol !== 'WSOL') continue;

                        // Final amounts in SOL
                        const finalSOLHuman = leg3.amountOutAtomic.div(D(10).pow(startDecimals));
                        const profitSOL = finalSOLHuman.minus(D(inputSOL));
                        const profitPct = D(inputSOL).gt(0)
                            ? profitSOL.div(D(inputSOL)).mul(100)
                            : D(0);

                        // Total fees (in human units of their input tokens; here just sum absolute)
                        const totalFeesHuman =
                            leg1.feePaidHuman.plus(leg2.feePaidHuman).plus(leg3.feePaidHuman);

                        // Average price impact over the 3 legs
                        const avgImpact = leg1.priceImpact
                            .plus(leg2.priceImpact)
                            .plus(leg3.priceImpact)
                            .div(3);

                        results.push({
                            inputAtomicStart: inputAtomic,
                            pools: [p1, p2, p3],
                            token: tok,
                            legs: [
                                {
                                    poolObj: p1,
                                    from: 'SOL',
                                    to: tok,
                                    poolAddress: leg1.poolAddress,
                                    dex: leg1.dex,
                                    poolType: leg1.poolType,
                                    inAmount: leg1.amountInHuman.toString(),
                                    outAmount: leg1.amountOutHuman.toString(),
                                    feePaid: leg1.feePaidHuman.toString(),
                                    midPrice: leg1.midPrice.toString(),
                                    execPrice: leg1.execPrice.toString(),
                                    priceImpact: leg1.priceImpact.toString()
                                },
                                {
                                    poolObj: p2,
                                    from: tok,
                                    to: 'USDC',
                                    poolAddress: leg2.poolAddress,
                                    dex: leg2.dex,
                                    poolType: leg2.poolType,
                                    inAmount: leg2.amountInHuman.toString(),
                                    outAmount: leg2.amountOutHuman.toString(),
                                    feePaid: leg2.feePaidHuman.toString(),
                                    midPrice: leg2.midPrice.toString(),
                                    execPrice: leg2.execPrice.toString(),
                                    priceImpact: leg2.priceImpact.toString()
                                },
                                {
                                    poolObj: p3,
                                    from: 'USDC',
                                    to: 'SOL',
                                    poolAddress: leg3.poolAddress,
                                    dex: leg3.dex,
                                    poolType: leg3.poolType,
                                    inAmount: leg3.amountInHuman.toString(),
                                    outAmount: leg3.amountOutHuman.toString(),
                                    feePaid: leg3.feePaidHuman.toString(),
                                    midPrice: leg3.midPrice.toString(),
                                    execPrice: leg3.execPrice.toString(),
                                    priceImpact: leg3.priceImpact.toString()
                                }
                            ],
                            inputSOL: inputSOL.toString(),
                            finalSOL: finalSOLHuman.toString(),
                            profitSOL: profitSOL.toString(),
                            profitPct: profitPct.toString(),
                            totalFeesHuman: totalFeesHuman.toString(),
                            avgPriceImpact: avgImpact.toString(),
                            profitable: profitSOL.gt(0)
                        });
                    } catch (e) {
                        // If a particular route fails, skip it and continue scanning
                        // console.log('Route error:', e.message);
                        continue;
                    }
                }
            }
        }
    }

    // Sort by profit (descending)
    results.sort((a, b) => {
        const pa = D(a.profitSOL || 0);
        const pb = D(b.profitSOL || 0);
        return pb.comparedTo(pa);
    });

    const top = results.slice(0, maxResults);

    console.log(`✅ Triangular scan complete. Routes found: ${results.length}, returning top ${top.length}`);
    for (let i = 0; i < top.length; i++) {
        const r = top[i];
        console.log(
            `  ${i + 1}. ${r.token}: profit ${D(r.profitSOL).toFixed(6)} SOL (${D(r.profitPct).toFixed(4)}%), ` +
            `fees≈${D(r.totalFeesHuman).toFixed(6)}, avgImpact=${D(r.avgPriceImpact).mul(100).toFixed(4)}%`
        );
    }

    return top;
}

// ✅ RESTORED: Code that was previously removed - now properly wrapped in async function
async function executePendingOperations() {
    try {
        const step2OutputAtomic = await raydiumClmmSwap({
            poolKeys: solPool,
            poolInfo: solPool,
            inputTokenAmount: new TokenAmount(new Token(TOKEN_PROGRAM_ID, new PublicKey(USDC_MINT), 6, 'USDC', 'USDC'), inputLamports),
            outputToken: new Token(TOKEN_PROGRAM_ID, new PublicKey(SOL_MINT), 9, 'SOL', 'SOL'),
            slippage: new Percent(1, 100),
            walletTokenAccounts: walletTokenAccounts,
            wallet: wallet
        });

        const step3OutputAtomic = await raydiumClmmSwap({
            poolKeys: usdcPool,
            poolInfo: usdcPool,
            inputTokenAmount: new TokenAmount(new Token(TOKEN_PROGRAM_ID, new PublicKey(SOL_MINT), 9, 'SOL', 'SOL'), step1OutputAtomic),
            outputToken: new Token(TOKEN_PROGRAM_ID, new PublicKey(USDC_MINT), 6, 'USDC', 'USDC'),
            slippage: new Percent(1, 100),
            walletTokenAccounts: walletTokenAccounts,
            wallet: wallet
        });

        console.log('Operations completed successfully');
        return { step2OutputAtomic, step3OutputAtomic };
    } catch (error) {
        console.error('Error in pending operations:', error);
        throw error;
    }
}

// Exports
module.exports = {
    // Core functions
    loadPoolsLocal,
    findTriangularArbitrage_SOL_TOKEN_USDC_SOL,

    // Pool and arbitrage utilities
    getPoolsForPair,
    executeArb,
    findBestForPair,
    executeArbRoute,
    processLegLocal,

    // Pool enrichment functions
    // NEW: Fast batch enrichment
    batchEnrichPoolsWithFreshReserves,
    getBatchFetcher,

    // Keep old function for compatibility (but deprecated)
    //enrichPoolWithFreshReserves: enrichPoolWithFreshReserves_SLOW_DEPRECATED,

    // Utility functions
    convertPoolForMath,
    detectPoolType,
    buildOrientedPool,
    loadAllLivePools,

    // Math utilities
    toDecimal,
    humanToAtomic,
    atomicToHuman,
    executePendingOperations: executePendingOperations,

    // Constants
    DEFAULT_PAIR,
    defaultTestAmount
};


if (require.main === module) {
    (async () => {
        const connection = defaultConnection;
        console.log('🧪 Runner starting (fast enrich -> triangular scan -> flashloan prep)...\n');

        const pools = await loadPoolsLocal();
        console.log(`📦 Loaded ${pools.length} pools\n`);

        const start = Date.now();
        const enriched = await batchEnrichPoolsWithFreshReserves(pools, connection);
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);

        console.log(`\n⏱️  Enrich time: ${elapsed}s`);
        console.log(`✅ Enriched ${enriched.filter(p => p._enriched).length}/${pools.length} pools\n`);

        const sample = enriched.find(p => p._enriched);
        if (sample) {
            console.log('Sample enriched pool:');
            console.log(`  Address: ${sample.poolAddress}`);
            console.log(`  DEX: ${sample.dex}`);
            console.log(`  xReserve: ${sample.xReserve}`);
            console.log(`  yReserve: ${sample.yReserve}`);
            console.log(`  Source: ${sample._reserveSource}\n`);
        }

        // Triangular scan (SOL -> TOKEN -> USDC -> SOL) if requested
        if (process.env.FULL_RUN || process.env.RUN_TRIANGULAR) {
            const routes = await findTriangularArbitrage_SOL_TOKEN_USDC_SOL(enriched, { maxResults: 5 });
            console.log(`\n🔁 Triangular routes found: ${routes.length}`);
            if (routes[0]) {
                console.log('Top route preview:', JSON.stringify(routes[0], null, 2));

                // Try to execute the best route locally (simulation) to ensure wiring reaches the flashloan stage
                try {
                    const best = routes[0];
                    const routeForExec = best.legs
                        .map((leg, idx) => {
                            const pool = leg.poolObj || (best.pools && best.pools[idx]);
                            if (!pool) return null;
                            const base = sym(pool.baseToken?.symbol || pool.baseSymbol);
                            const dir = leg.tokenInSymbol === base ? 'base_to_quote' : 'quote_to_base';
                            return { pool, direction: dir };
                        })
                        .filter(Boolean);

                    if (routeForExec.length === best.legs.length) {
                        const startAtomic = best.inputAtomicStart || D(process.env.DEFAULT_TEST_AMOUNT || 10).mul(D(10).pow(9));
                        const execResult = await executeArbRoute(routeForExec, startAtomic);
                        console.log('\n🧪 executeArbRoute result:', JSON.stringify(execResult, null, 2));
                    } else {
                        console.log('⚠️  Could not build executable route (missing pool objects); skipping executeArbRoute.');
                    }
                } catch (err) {
                    console.warn('⚠️  executeArbRoute simulation failed:', err.message || err);
                }
            }

            // Flashloan prep if builder available
            if (routes[0] && flashloanSwaps && typeof flashloanSwaps.kaminoFlashloanBuilder === 'function') {
                console.log('\n⚡ Flashloan builder available – wire executeArb with the best route when ready.');
            } else {
                console.log('\n⚠️  Flashloan builder not available in this run; scanned through to route discovery.');
            }
        }
    })().catch(console.error);
}

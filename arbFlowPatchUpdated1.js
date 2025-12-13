// arbFlow2ndBatch_fixed.js
// Full-file replacement: triangular arbitrage flow with correct atomic <-> human propagation
// Assumes processor.js exports: processSwap({pool,dx,opts}) and computeTotalCostTokenOut(pool,amountAtomic,{returnBreakdown})
const Decimal = require('decimal.js');
const path = require('path');
const fs = require('fs');
const { Connection } = require('@solana/web3.js');
const PROJECT_ROOT = path.resolve(__dirname);
const POOLS_JSON = path.join(PROJECT_ROOT, 'output', 'all_pools_enriched.json');
const { EnhancedFreshReserveFetcher } = require('./enhancedFreshReserveFetcher.js');
const { EnhancedBatchReserveFetcher } = require('./enhancedBatchReserveFetcher.js');
const flashloanSwaps = require('./executor/flashloanSwaps.js');
const DEFAULT_RPC =
    process.env.SOLANA_RPC_URL ||
    process.env.ALCHEMY_RPC_URL ||
    process.env.QUIKNODE_RPC_ENDPOINT ||
    'https://api.mainnet-beta.solana.com';
const defaultConnection = new Connection(DEFAULT_RPC, 'confirmed');

const processor = require('./utils/processor.js');
// Import triangular arbitrage engine (replaces complex inline implementation)
const triangularEngine = require('./utils/triangularEngineUnified');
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
    const flashEvaluatorModule = require('./utils/flashloanPoolEvaluator.js');
    flashEvaluator = flashEvaluatorModule.evaluatePools;
} catch (e) {
    // optional
}
// Missing imports for the merge
const PoolManager = require('./utils/PoolManager.js');
const PoolAddressRegistry = require('./utils/PoolAddressRegistry.js');
const poolSelector = require('./utils/poolSelector.js');
// Small helpers
const sym = s => (s || '').toString().toUpperCase();
const D = x => new Decimal(x || 0);
const { loadMeteoraLivePools } = require('./utils/meteoraLivePools.js');
const { loadRaydiumCpmmLivePools } = require('./utils/raydiumCPMMlivePools.js');
const { loadRaydiumClmmLivePools } = require('./utils/raydiumCLMMlivePools.js');
const { loadOrcaClmmLivePools } = require('./utils/orcaClmmLivePools.js');

const defaultTestAmount = process.env.DEFAULT_TEST_AMOUNT || '10';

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

// -----------------------------
// Reserve + token helpers
// -----------------------------

function getDecimalsForMint(pool, mint) {
    const bMint = pool.baseToken?.mint || pool.baseMint;
    const qMint = pool.quoteToken?.mint || pool.quoteMint;
    if (String(mint) === String(bMint)) return (pool.baseDecimals ?? pool.baseToken?.decimals ?? 9);
    if (String(mint) === String(qMint)) return (pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6);
    // fallback: prefer baseDecimals if unknown
    return (pool.baseDecimals ?? pool.baseToken?.decimals ?? 9);
}

function atomicToHuman(atomic, decimals) {
    return new Decimal(atomic || 0).div(Decimal.pow(10, decimals));
}
function humanToAtomic(human, decimals) {
    // keep full precision; caller can .floor() if needed
    return new Decimal(human || 0).mul(Decimal.pow(10, decimals));
}

/**
 * Normalize reserves so processor always sees xReserve/yReserve AMOUNTS (not reserve_x addresses).
 * Call this ONCE on every pool before using it in swaps.
 */
function ensureAmountReserves(pool) {
    if (!pool) return pool;
    const out = pool;

    // If xReserve/yReserve already set, keep them.
    // Otherwise map from known cache shapes.
    const raw = out.raw || out._original?.raw || out._original || {};

    const xAmt =
        out.xReserve ??
        out.liquidityX ?? // DLMM sometimes stores amounts here
        raw.reserve_x_amount ??
        raw.reserveXAmount ??
        raw.reserve_x ??
        raw.xReserveAmount;

    const yAmt =
        out.yReserve ??
        out.liquidityY ??
        raw.reserve_y_amount ??
        raw.reserveYAmount ??
        raw.reserve_y ??
        raw.yReserveAmount;

    if (xAmt !== undefined && xAmt !== null) out.xReserve = xAmt;
    if (yAmt !== undefined && yAmt !== null) out.yReserve = yAmt;

    // DLMM compat: if liquidityX/Y are missing but we have reserves, copy.
    if (out.liquidityX === undefined && out.xReserve !== undefined) out.liquidityX = out.xReserve;
    if (out.liquidityY === undefined && out.yReserve !== undefined) out.liquidityY = out.yReserve;

    return out;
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
        fee: pool.fee || pool.feePct,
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
// Simple local pools cache
// At startup (once)
const registry = new PoolAddressRegistry({
    cachePath: './pool_registry_cache***.json'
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

    // Map to x/y decimals for consistent access
    xform.xDecimals = xform.baseDecimals;
    xform.yDecimals = xform.quoteDecimals;
    xform.xSymbol = xform.baseToken.symbol;
    xform.ySymbol = xform.quoteToken.symbol;
    xform.baseMint = xform.baseToken.mint;
    xform.quoteMint = xform.quoteToken.mint;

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
        console.log(`📦 Using cached pools: ${_poolsCache.length}`);

        // Add DEX breakdown logging
        const dexBreakdown = {};
        _poolsCache.forEach(pool => {
            const dex = pool.dex || 'unknown';
            dexBreakdown[dex] = (dexBreakdown[dex] || 0) + 1;
        });

        console.log('📊 DEX Breakdown:', Object.entries(dexBreakdown)
            .map(([dex, count]) => `${dex}:${count}`).join(', '));

        return _poolsCache;
    }

    // STREAMLINED: Only load from our optimized registry cache
    console.log('🔄 Loading pools from optimized registry...');

    const pm = new PoolManager({ strict: false, logLevel: 'error' });

    // Try comprehensive pool data first (has reserves)
    const registryPath = path.join(PROJECT_ROOT, 'output', 'comprehensive_pool_data***.json');
    if (fs.existsSync(registryPath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
            const pools = Array.isArray(raw) ? raw : (raw.pools || []);

            if (pools.length > 0) {
                const processed = pm.processPools(pools);
                _poolsCache = processed.valid;

                // Add DEX breakdown logging
                const dexBreakdown = {};
                _poolsCache.forEach(pool => {
                    const dex = pool.dex || 'unknown';
                    dexBreakdown[dex] = (dexBreakdown[dex] || 0) + 1;
                });

                console.log(`✅ Loaded ${_poolsCache.length} pools from registry cache***`);
                console.log('📊 DEX Breakdown:', Object.entries(dexBreakdown)
                    .map(([dex, count]) => `${dex}:${count}`).join(', '));

                return _poolsCache;
            }
        } catch (e) {
            console.warn('Failed to load registry cache***:', e.message);
        }
    }

    // Fallback to other sources only if registry cache fails
    console.log('⚠️ Registry cache*** not found, trying fallback sources...');

    const sources = [
        path.join(PROJECT_ROOT, 'output', 'pool_registry_comprehensive***.json'),
        path.join(PROJECT_ROOT, 'pool_registry_cache***.json'),  // Original with reserves
        path.join(PROJECT_ROOT, 'output', 'all_pools_enriched.json'),
    ];

    for (const src of sources) {
        if (!fs.existsSync(src)) continue;
        try {
            const raw = JSON.parse(fs.readFileSync(src, 'utf8'));
            const arr = Array.isArray(raw) ? raw : (raw.pools || []);

            if (arr.length > 0) {
                const processed = pm.processPools(arr);
                _poolsCache = processed.valid;

                // Add DEX breakdown
                const dexBreakdown = {};
                _poolsCache.forEach(pool => {
                    const dex = pool.dex || 'unknown';
                    dexBreakdown[dex] = (dexBreakdown[dex] || 0) + 1;
                });

                console.log(`✅ Loaded ${_poolsCache.length} pools from ${path.basename(src)}`);
                console.log('📊 DEX Breakdown:', Object.entries(dexBreakdown)
                    .map(([dex, count]) => `${dex}:${count}`).join(', '));

                return _poolsCache;
            }
        } catch (e) {
            console.warn(`Failed to load ${path.basename(src)}:`, e.message);
        }
    }

    console.warn('❌ No pools loaded from any source');
    _poolsCache = [];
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
 * Orient a pool so that the swap is always X(inputMint) -> Y(outputMint)
 * without changing the *meaning* of decimals/reserves.
 *
 * IMPORTANT:
 * - processor.processSwap expects:
 *   - dx is ATOMIC of X
 *   - pool.xReserve/pool.yReserve are ATOMIC of X/Y
 *   - returns dy in HUMAN units of Y (per your current processor contract)
 */
function orientPoolForSwap(pool, inputMint, outputMint) {
    const bMint = String(pool.baseToken?.mint || pool.baseMint || "");
    const qMint = String(pool.quoteToken?.mint || pool.quoteMint || "");

    const baseDec = (pool.baseDecimals ?? pool.baseToken?.decimals ?? 9);
    const quoteDec = (pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6);

    const type = String(pool.poolType || pool.type || "").toLowerCase();
    const fee = (pool.fee ?? pool.feePct ?? 0);

    // Ensure reserves exist (amounts, not addresses)
    ensureAmountReserves(pool);

    if (!pool.xReserve || !pool.yReserve) {
        throw new Error(`Missing pool reserves amounts: xReserve=${pool.xReserve}, yReserve=${pool.yReserve} (${pool.poolAddress || pool.id})`);
    }

    // Case 1: base -> quote
    if (String(inputMint) === bMint && String(outputMint) === qMint) {
        return {
            type,
            fee,
            xReserve: pool.xReserve, // base amount
            yReserve: pool.yReserve, // quote amount
            baseDecimals: baseDec,
            quoteDecimals: quoteDec,
            // DLMM/CLMM extras (pass-through)
            bins: pool.bins || pool.dlmm?.bins || null,
            clmm: pool.clmm || null,
            // metadata
            _poolRef: pool
        };
    }

    // Case 2: quote -> base (flip)
    if (String(inputMint) === qMint && String(outputMint) === bMint) {
        return {
            type,
            fee,
            xReserve: pool.yReserve, // input is quote, so X=quote reserve
            yReserve: pool.xReserve, // output is base, so Y=base reserve
            baseDecimals: quoteDec,  // X decimals
            quoteDecimals: baseDec,  // Y decimals
            bins: pool.bins || pool.dlmm?.bins || null,
            clmm: pool.clmm || null,
            _poolRef: pool
        };
    }

    throw new Error(`Pool does not connect input/output mints. pool=${pool.poolAddress || pool.id}`);
}

/**
 * Simulate ONE hop with strict atomic->human->atomic propagation.
 * Returns:
 * - outAtomic: ATOMIC of output token
 * - outHuman: HUMAN of output token
 * - debug: executionPrice/midPrice/priceImpact (from processor)
 */
async function simulateHop({ processor, pool, inMint, outMint, inAtomic, legIndex = 0 }) {
    console.log(`\n🔍 ===== LEG ${legIndex + 1} SIMULATION =====`);
    console.log(`Input: ${inMint} → Output: ${outMint}`);
    console.log(`Pool: ${pool.poolAddress || pool.id} (${pool.dex})`);

    const oriented = orientPoolForSwap(pool, inMint, outMint);

    // Log input details
    const inputAtomic = new Decimal(inAtomic);
    const inputHuman = atomicToHuman(inputAtomic, oriented.baseDecimals);

    console.log(`📊 INPUT ANALYSIS:`);
    console.log(`   Atomic: ${inputAtomic.toString()}`);
    console.log(`   Human: ${inputHuman.toString()}`);
    console.log(`   Decimals: ${oriented.baseDecimals}`);
    console.log(`   Fee Rate: ${oriented.fee || 0}`);
    console.log(`   Pool Reserves: x=${oriented.xReserve}, y=${oriented.yReserve}`);

    // dx is ATOMIC of input token
    const sim = await processor.processSwap({
        pool: oriented,
        dx: inputAtomic.toString(),
        opts: { feeRate: oriented.fee, omitDenorm: false }
    });

    if (!sim || sim.dy === undefined || sim.dy === null) {
        throw new Error(`processSwap returned no dy for pool=${pool.poolAddress || pool.id}`);
    }

    // processor returns dy in HUMAN output units
    const outHuman = new Decimal(sim.dy);

    // Convert to ATOMIC output for next leg
    const outAtomic = humanToAtomic(outHuman, oriented.quoteDecimals);

    console.log(`📈 PROCESSSWAP RESULTS (fees already deducted):`);
    console.log(`   Output Human: ${outHuman.toString()}`);
    console.log(`   Output Atomic: ${outAtomic.toString()}`);
    console.log(`   Output Decimals: ${oriented.quoteDecimals}`);
    console.log(`   Execution Price: ${sim.executionPrice || 'N/A'}`);
    console.log(`   Mid Price: ${sim.midPrice || 'N/A'}`);
    console.log(`   Price Impact: ${sim.priceImpact || 'N/A'}%`);
    console.log(`   Fee Paid (Human): ${sim.feePaid || 'N/A'}`);

    // Calculate cost breakdown for analysis ONLY
    const costAnalysis = await processor.computeTotalCostTokenOut(oriented, inputAtomic.toString(), {
        returnBreakdown: true,
        midPrice: sim.midPrice,
        executionPrice: sim.executionPrice
    });

    console.log(`💰 COST ANALYSIS (for ranking only - NOT deducted again):`);
    console.log(`   Total Cost: ${costAnalysis.totalCostTokenOutHuman || costAnalysis}`);
    if (costAnalysis.breakdown) {
        console.log(`   Breakdown:`, costAnalysis.breakdown);
    }

    // Verify unit consistency
    const expectedAtomic = outHuman.mul(Decimal.pow(10, oriented.quoteDecimals));
    const atomicDiff = outAtomic.minus(expectedAtomic).abs();
    const isConsistent = atomicDiff.lt(1); // Allow for small rounding

    console.log(`🔍 UNIT CONSISTENCY CHECK:`);
    console.log(`   Expected Atomic: ${expectedAtomic.toString()}`);
    console.log(`   Actual Atomic: ${outAtomic.toString()}`);
    console.log(`   Difference: ${atomicDiff.toString()}`);
    console.log(`   ✅ Consistent: ${isConsistent}`);

    if (!isConsistent) {
        console.warn(`⚠️  Unit inconsistency detected! This could indicate decimal conversion issues.`);
    }

    return {
        oriented,
        outHuman,
        outAtomic,
        inputAtomic,
        inputHuman,
        costAnalysis,
        debug: {
            executionPrice: sim.executionPrice?.toString?.() ?? String(sim.executionPrice || ""),
            midPrice: sim.midPrice?.toString?.() ?? String(sim.midPrice || ""),
            priceImpact: sim.priceImpact?.toString?.() ?? String(sim.priceImpact || ""),
            feePaid: sim.feePaid?.toString?.() ?? String(sim.feePaid || "")
        }
    };
}

/**
 * Cost is for RANKING ONLY.
 * Must NOT be subtracted from hop amounts, otherwise double-deduction happens.
 */
async function estimateHopCostAtomic({ processor, rawPool, inAtomic }) {
    if (!processor || typeof processor.computeTotalCostTokenOut !== "function") return new Decimal(0);

    // computeTotalCostTokenOut contract in your codebase is inconsistent across versions.
    // We support:
    //  (a) returns { totalCost, breakdown }
    //  (b) returns { slippageCostTokenOut } / { priceDiffPct, slippageCostTokenOut }
    //  (c) returns a Decimal/number
    const res = await processor.computeTotalCostTokenOut(rawPool, String(inAtomic), { returnBreakdown: true });

    if (!res) return new Decimal(0);

    if (res.totalCost !== undefined) return new Decimal(res.totalCost);
    if (res.slippageCostTokenOut !== undefined) return new Decimal(res.slippageCostTokenOut);
    if (res.breakdown?.slippageCost !== undefined) return new Decimal(res.breakdown.slippageCost);

    return new Decimal(res || 0);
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
    const pools = await enrichPoolsWithFreshReserves(cachedPools, connection);

    // Fix the wrong freshCount filter and the computeTotalCostTokenOut call
    const freshCount = pools.filter(p => p._reserveSource &&
        (p._reserveSource.includes('api') ||
            p._reserveSource.includes('cache') ||
            p._reserveSource.includes('rpc') ||
            p._reserveSource === 'live')).length;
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

    // Use enriched pools directly for quotes (no double enrichment)
    const enrichedPools = pools.filter(p => p.reserveA && p.reserveB);
    console.log(`\n✅ Using ${enrichedPools.length} pools with live reserves for trading...\n`);

    // Quote each enriched pool
    const quotes = [];
    let successCount = 0;
    let quoteFailCount = 0;

    for (const pool of enrichedPools) {
        try {
            // Fix: Use processor.computeTotalCostTokenOut instead of bare function
            const quote = processor.computeTotalCostTokenOut(pool, amount, { returnBreakdown: true });
            quotes.push({ pool, quote, error: null });
            successCount++;
        } catch (err) {
            console.warn(`⚠️  Quote failed for ${pool.poolAddress} (${pool.poolType}): ${err.message}`);
            quotes.push({ pool, quote: null, error: err.message });
            quoteFailCount++;
        }
    }

    console.log(`Quotes: ${successCount} success, ${quoteFailCount} failed`);

    // Evaluate pools using enriched data
    const evaluated = flashEvaluator
        ? flashEvaluator({
            pools: enrichedPools,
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
        sim = processSwap({
            pool,
            dx: dxAtomicStr,
            opts: { feeRate: pool.fee ?? 0, omitDenorm: false }
        });
    } catch (err) {
        throw new Error(`processLegLocal: processSwap error: ${err && err.message ? err.message : String(err)}`);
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

/**
 * SwapContext factory function - creates a swap context object
 * @param {Object} props - Properties for the swap context
 * @returns {Object} SwapContext object
 */
function SwapContext(props) {
    return {
        // ---- identity ----
        legIndex: props.legIndex || 0,                // 0,1,2
        poolId: props.poolId || '',
        poolType: props.poolType || 'cpmm',           // 'cpmm' | 'clmm' | 'dlmm'
        dex: props.dex || 'raydium',                  // 'raydium' | 'orca' | 'meteora'

        // ---- tokens ----
        inputMint: props.inputMint || '',
        outputMint: props.outputMint || '',
        inputDecimals: props.inputDecimals || 0,
        outputDecimals: props.outputDecimals || 0,

        // ---- amounts ----
        inputAtomic: props.inputAtomic,               // atomic IN (authoritative)
        inputHuman: props.inputHuman,                 // derived, never authoritative
        outputHuman: props.outputHuman,               // from processSwap
        outputAtomic: props.outputAtomic,             // derived, becomes next leg input

        // ---- pricing ----
        midPrice: props.midPrice,                     // human
        executionPrice: props.executionPrice,         // human
        priceImpact: props.priceImpact,               // fraction (0.01 = 1%)

        // ---- costs (DO NOT alter amounts) ----
        feePaidHuman: props.feePaidHuman,             // input token
        slippageCostTokenOutHuman: props.slippageCostTokenOutHuman,
        totalCostTokenOutHuman: props.totalCostTokenOutHuman, // slippage + optional on-chain fee

        // ---- bookkeeping ----
        feeRate: props.feeRate,
        isReverse: props.isReverse || false,
        success: props.success || false
    };
}

function executeTriangularRoute(route, startAtomic) {
    let currentAtomic = new Decimal(startAtomic)
    const contexts = []

    for (let i = 0; i < route.length; i++) {
        const leg = route[i]

        const sim = processSwap({
            pool: leg.orientedPool,
            dx: currentAtomic.toString(),
            opts: { feeRate: leg.feeRate }
        })

        const outputAtomic = sim.dy.mul(
            Decimal.pow(10, leg.outputDecimals)
        )

        const ctx = SwapContext({
            legIndex: i,
            poolId: leg.poolId,
            poolType: leg.poolType,
            dex: leg.dex,

            inputMint: leg.inputMint,
            outputMint: leg.outputMint,
            inputDecimals: leg.inputDecimals,
            outputDecimals: leg.outputDecimals,

            inputAtomic: currentAtomic,
            inputHuman: currentAtomic.div(Decimal.pow(10, leg.inputDecimals)),

            outputHuman: sim.dy,
            outputAtomic,

            midPrice: sim.midPrice,
            executionPrice: sim.executionPrice,
            priceImpact: sim.priceImpact,

            feePaidHuman: sim.feePaid,
            slippageCostTokenOutHuman: Decimal(0), // filled by cost fn
            totalCostTokenOutHuman: Decimal(0),

            feeRate: Decimal(leg.feeRate),
            isReverse: leg.isReverse,
            success: true
        })

        contexts.push(ctx)
        currentAtomic = outputAtomic
    }

    return contexts
}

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

        return enrichedPools;
    } catch (err) {
        console.error('❌ Batch enrichment failed:', err.message);
        console.log('⚠️  Falling back to original pools (no enrichment)\n');
        return pools;
    }
}

/**
 * LIVE Individual Pool Enrichment - Enriches each pool with live reserves
 * More reliable than batch, avoids 429 rate limit errors
 */
async function enrichPoolsWithFreshReserves(pools, connection = null) {
    console.log('\n╔════════════════════════════════════════════════════════════════╗');
    console.log('║   ⚡ LIVE Individual Pool Reserve Enrichment                  ║');
    console.log('╚════════════════════════════════════════════════════════════════╝\n');

    // normalize input
    if (pools && !Array.isArray(pools) && typeof pools === 'object') {
        pools = Array.isArray(pools.pools) ? pools.pools : Array.isArray(pools.data) ? pools.data : [];
    }
    if (!Array.isArray(pools)) {
        console.log('🔄 Pool enrichment skipped: no pools provided');
        return [];
    }

    const start = Date.now();
    const enrichedPools = [];
    let successCount = 0;
    let failCount = 0;

    console.log(`📊 Enriching ${pools.length} pools with live reserves...\n`);

    for (let i = 0; i < pools.length; i++) {
        const pool = pools[i];
        try {
            const enriched = await freshReserveFetcher.enrichPoolWithReserves(pool);
            if (enriched && enriched.reserveA && enriched.reserveB) {
                enrichedPools.push(enriched);
                successCount++;
                process.stdout.write(`\r✅ Pool ${i + 1}/${pools.length} (${pool.poolType || 'unknown'}) - Success: ${successCount}, Failed: ${failCount}`);
            } else {
                failCount++;
                process.stdout.write(`\r⚠️  Pool ${i + 1}/${pools.length} (${pool.poolType || 'unknown'}) - Success: ${successCount}, Failed: ${failCount}`);
            }
        } catch (err) {
            failCount++;
            if (i % 10 === 0) { // Log detailed errors occasionally
                console.log(`\n⚠️  Pool ${pool.poolAddress} enrichment failed: ${err.message}`);
            }
            process.stdout.write(`\r⚠️  Pool ${i + 1}/${pools.length} (${pool.poolType || 'unknown'}) - Success: ${successCount}, Failed: ${failCount}`);
        }

        // Small delay to avoid overwhelming RPC
        if (i % 10 === 0 && i > 0) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`\n\n✅ Individual enrichment complete in ${elapsed}s`);
    console.log(`   Success: ${successCount}/${pools.length} pools`);
    console.log(`   Failed: ${failCount}/${pools.length} pools\n`);

    return enrichedPools;
}

// Optional: fast SDK loader (loaderSDK) if enabled
async function enrichPoolsWithLoaderSDK(pools, connection) {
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


        console.log(`\n⚡ Fast batch enriching ${pools.length} pools...`);

        // Use FAST batch enrichment (30-60x faster!)

        const failedCount = enrichedPools.length - successCount;

        console.log(`✅ Enrichment done: ${successCount} success, ${failedCount} failed/skipped (kept originals on fail)\n`);
        return enrichedPools;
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
/**
 * Triangular arbitrage engine:
 *    SOL -> TOKEN -> USDC -> SOL
 *
 * - Only considers tokens that have BOTH:
 *      * a SOL pair   (SOL/TOKEN or TOKEN/SOL)
 *      * a USDC pair  (USDC/TOKEN or TOKEN/USDC)
 * - Uses processor.processSwap for ALL swap math
 * - Uses 9 decimals for SOL, 6 decimals for USDC
 * - Returns routes sorted by profit in SOL (descending)
 *
 * @param {Array|null} poolsArg  Optional preloaded pools; if null, uses loadPoolsLocal()
 * @param {Number|String} inputSOLHuman  Input SOL in human units (e.g. 10 = 10 SOL)
 * @param {Object} opts  { maxRoutes?: number, minProfitPct?: number }
 */
/**
 * ✅ DLMM-safe triangular finder: tokenA -> tokenB -> tokenC -> tokenA
 *
 * Common usage:
 * - tokenA = SOL mint
 * - tokenB = intermediate mint
 * - tokenC = USDC mint
 * - tokenA = SOL mint again
 */
async function findTriangularArbitrageUnified({
    processor,
    pools,
    tokenA,          // mint string
    tokenBList,      // array of intermediate mints OR symbols; prefer mints
    tokenC,          // mint string
    inputAAtomic,    // atomic of tokenA
    opts = {}
}) {
    if (!processor) throw new Error("processor is required");
    if (!Array.isArray(pools) || pools.length === 0) return [];

    const minProfitPct = new Decimal(opts.minProfitPct ?? 0);
    const maxResults = opts.maxResults ?? 20;

    // normalize pools once
    const normPools = pools.map(p => ensureAmountReserves(p));

    const connects = (p, m1, m2) => {
        const b = String(p.baseToken?.mint || p.baseMint || "");
        const q = String(p.quoteToken?.mint || p.quoteMint || "");
        return (b === String(m1) && q === String(m2)) || (b === String(m2) && q === String(m1));
    };

    // Pre-index pools by mint pair key for speed
    const poolMap = new Map();
    for (const p of normPools) {
        const b = String(p.baseToken?.mint || p.baseMint || "");
        const q = String(p.quoteToken?.mint || p.quoteMint || "");
        if (!b || !q) continue;
        const k1 = `${b}::${q}`;
        const k2 = `${q}::${b}`;
        if (!poolMap.has(k1)) poolMap.set(k1, []);
        if (!poolMap.has(k2)) poolMap.set(k2, []);
        poolMap.get(k1).push(p);
        poolMap.get(k2).push(p);
    }

    const getPools = (m1, m2) => poolMap.get(`${String(m1)}::${String(m2)}`) || [];

    const results = [];

    for (const tokenB of tokenBList) {
        const poolsAB = getPools(tokenA, tokenB);
        const poolsBC = getPools(tokenB, tokenC);
        const poolsCA = getPools(tokenC, tokenA);

        if (!poolsAB.length || !poolsBC.length || !poolsCA.length) continue;

        // Explore small cartesian product; you can add pruning later.
        for (const pAB of poolsAB) {
            for (const pBC of poolsBC) {
                for (const pCA of poolsCA) {
                    try {
                        console.log(`\n🚀 ===== TESTING TRIANGULAR ROUTE =====`);
                        console.log(`${tokenA} → ${tokenB} → ${tokenC} → ${tokenA}`);
                        console.log(`Pools: ${pAB.poolAddress || pAB.id} → ${pBC.poolAddress || pBC.id} → ${pCA.poolAddress || pCA.id}`);
                        console.log(`Input: ${inputAAtomic} atomic units of tokenA`);

                        // ---- LEG 1: A -> B
                        const leg1 = await simulateHop({
                            processor,
                            pool: pAB,
                            inMint: tokenA,
                            outMint: tokenB,
                            inAtomic: inputAAtomic,
                            legIndex: 0
                        });

                        // STRICT propagation:
                        const leg2InputAtomic = leg1.outAtomic;
                        console.log(`\n➡️  LEG 1→2 PROPAGATION: ${leg2InputAtomic.toString()} atomic`);

                        // ---- LEG 2: B -> C
                        const leg2 = await simulateHop({
                            processor,
                            pool: pBC,
                            inMint: tokenB,
                            outMint: tokenC,
                            inAtomic: leg2InputAtomic,
                            legIndex: 1
                        });

                        const leg3InputAtomic = leg2.outAtomic;
                        console.log(`\n➡️  LEG 2→3 PROPAGATION: ${leg3InputAtomic.toString()} atomic`);

                        // ---- LEG 3: C -> A
                        const leg3 = await simulateHop({
                            processor,
                            pool: pCA,
                            inMint: tokenC,
                            outMint: tokenA,
                            inAtomic: leg3InputAtomic,
                            legIndex: 2
                        });

                        const finalAAtomic = leg3.outAtomic;

                        // COMPREHENSIVE PROFIT ANALYSIS
                        console.log(`\n💹 ===== ROUTE PROFIT ANALYSIS =====`);

                        const inputAtomicDecimal = new Decimal(inputAAtomic);
                        const finalAtomicDecimal = new Decimal(finalAAtomic);
                        const profitAtomic = finalAtomicDecimal.minus(inputAtomicDecimal);
                        const profitHuman = atomicToHuman(profitAtomic.abs(), 9); // SOL has 9 decimals
                        const profitPct = inputAtomicDecimal.gt(0)
                            ? profitAtomic.div(inputAtomicDecimal).mul(100)
                            : new Decimal(0);

                        console.log(`📊 FINAL TALLY:`);
                        console.log(`   Input (atomic): ${inputAAtomic}`);
                        console.log(`   Output (atomic): ${finalAAtomic.toString()}`);
                        console.log(`   Profit (atomic): ${profitAtomic.toString()}`);
                        console.log(`   Profit (SOL): ${profitAtomic.gte(0) ? '+' : ''}${profitHuman.toString()}`);
                        console.log(`   Profit %: ${profitAtomic.gte(0) ? '+' : ''}${profitPct.toFixed(6)}%`);

                        // Track all costs for verification
                        const totalCostsAtomic = new Decimal(leg1.costAnalysis.totalCostTokenOutAtomic || 0)
                            .plus(new Decimal(leg2.costAnalysis.totalCostTokenOutAtomic || 0))
                            .plus(new Decimal(leg3.costAnalysis.totalCostTokenOutAtomic || 0));

                        console.log(`💰 COST SUMMARY (analytical only):`);
                        console.log(`   Leg 1 costs: ${leg1.costAnalysis.totalCostTokenOutHuman || leg1.costAnalysis}`);
                        console.log(`   Leg 2 costs: ${leg2.costAnalysis.totalCostTokenOutHuman || leg2.costAnalysis}`);
                        console.log(`   Leg 3 costs: ${leg3.costAnalysis.totalCostTokenOutHuman || leg3.costAnalysis}`);
                        console.log(`   Total costs (atomic): ${totalCostsAtomic.toString()}`);

                        // Verify no double deduction by checking if costs are already in the results
                        const theoreticalOutputWithoutCosts = new Decimal(inputAAtomic).plus(totalCostsAtomic);
                        console.log(`🔍 DOUBLE-DEDUCTION CHECK:`);
                        console.log(`   If costs were NOT already deducted: ${theoreticalOutputWithoutCosts.toString()}`);
                        console.log(`   Actual output: ${finalAAtomic.toString()}`);
                        console.log(`   ✅ Costs properly deducted in processSwap: ${finalAtomicDecimal.lt(theoreticalOutputWithoutCosts)}`);

                        // Profit in tokenA atomic
                        const profitAtomicFinal = new Decimal(finalAAtomic).minus(new Decimal(inputAAtomic));
                        const profitPctFinal = new Decimal(inputAAtomic).gt(0)
                            ? profitAtomicFinal.div(new Decimal(inputAAtomic)).mul(100)
                            : new Decimal(0);

                        // Costs ONLY for ranking (do not deduct from propagation)
                        const c1 = await estimateHopCostAtomic({ processor, rawPool: pAB, inAtomic: inputAAtomic });
                        const c2 = await estimateHopCostAtomic({ processor, rawPool: pBC, inAtomic: leg2InputAtomic });
                        const c3 = await estimateHopCostAtomic({ processor, rawPool: pCA, inAtomic: leg3InputAtomic });
                        const totalCostAtomic = new Decimal(c1).plus(c2).plus(c3);

                        // Score: profit - cost (still in "whatever units your computeTotalCostTokenOut returns")
                        const score = (opts.ignoreCost === true)
                            ? profitAtomicFinal
                            : profitAtomicFinal.minus(totalCostAtomic);

                        const pass = profitPctFinal.gte(minProfitPct);

                        console.log(`\n📋 ROUTE SUMMARY:`);
                        console.log(`   Pass threshold (${minProfitPct}%): ${pass ? '✅ YES' : '❌ NO'}`);
                        console.log(`   Score: ${score.toString()}`);
                        console.log(`   Will be added to results: ${pass}`);
                        console.log(`======================================\n`);

                        results.push({
                            tokenA, tokenB, tokenC,
                            pools: {
                                leg1: pAB.poolAddress || pAB.id,
                                leg2: pBC.poolAddress || pBC.id,
                                leg3: pCA.poolAddress || pCA.id
                            },
                            amounts: {
                                inputAAtomic: String(inputAAtomic),
                                leg1OutBAtomic: leg1.outAtomic.toString(),
                                leg2OutCAtomic: leg2.outAtomic.toString(),
                                finalAAtomic: finalAAtomic.toString()
                            },
                            profit: {
                                profitAtomic: profitAtomic.toString(),
                                profitPct: profitPct.toFixed(8)
                            },
                            costs: {
                                c1: c1.toString(),
                                c2: c2.toString(),
                                c3: c3.toString(),
                                totalCostAtomic: totalCostAtomic.toString()
                            },
                            score: score.toString(),
                            pass,
                            debug: {
                                leg1: leg1.debug,
                                leg2: leg2.debug,
                                leg3: leg3.debug
                            }
                        });
                    } catch (e) {
                        // skip bad routes
                    }
                }
            }
        }


        // Sort by score desc, then profitPct desc
        results.sort((a, b) => {
            const A = new Decimal(a.score || 0);
            const B = new Decimal(b.score || 0);
            if (!A.eq(B)) return B.comparedTo(A);
            return new Decimal(b.profit.profitPct || 0).comparedTo(new Decimal(a.profit.profitPct || 0));
        });

        // optional filter
        const filtered = results.filter(r => r.pass);
        return filtered.slice(0, maxResults);
    }

    // Sort by score desc, then profitPct desc
    results.sort((a, b) => {
        const A = new Decimal(a.score || 0);
        const B = new Decimal(b.score || 0);
        if (!A.eq(B)) return B.comparedTo(A);
        return new Decimal(b.profit.profitPct || 0).comparedTo(new Decimal(a.profit.profitPct || 0));
    });

    // optional filter
    const filtered = results.filter(r => r.pass);
    return filtered.slice(0, maxResults);
}
// Exports
module.exports = {
    // Core functions
    loadPoolsLocal,
    // Pool enrichment functions
    // NEW: Fast batch enrichment
    batchEnrichPoolsWithFreshReserves,
    getBatchFetcher,
    // Individual pool enrichment with live reserves
    enrichPoolsWithFreshReserves,
    findTriangularArbitrageUnified,
    // PoolManager access
    poolManager,
    getPoolManagerStats,
    validatePool,

    // Pool and arbitrage utilities
    getPoolsForPair,
    executeArb,
    findBestForPair,
    executeArbRoute,
    processLegLocal,

    // Utility functions
    convertPoolForMath,
    detectPoolType,
    buildOrientedPool,

    // Math utilities
    toDecimal,
    humanToAtomic,
    atomicToHuman,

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
        const enriched = await enrichPoolsWithFreshReserves(pools, connection);
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);

        console.log(`\n⏱️  Enrich time: ${elapsed}s`);
        console.log(`✅ Enriched ${enriched.filter(p => p._enriched).length}/${pools.length} pools\n`);

        // 🔍 DETAILED PRICE & RESERVE ANALYSIS
        console.log('\n' + '='.repeat(80));
        console.log('📊 DOWNLOADED PRICE & RESERVE ANALYSIS');
        console.log('='.repeat(80));

        const enrichedPools = enriched.filter(p => p._enriched);
        console.log(`\n✅ Successfully enriched pools: ${enrichedPools.length}/${pools.length}`);

        // Group by DEX
        const byDex = {};
        enrichedPools.forEach(p => {
            const dex = p.dex || 'unknown';
            if (!byDex[dex]) byDex[dex] = [];
            byDex[dex].push(p);
        });

        console.log('\n📈 POOLS BY DEX:');
        Object.entries(byDex).forEach(([dex, pools]) => {
            console.log(`  ${dex}: ${pools.length} pools`);
        });

        // Show detailed price data for a few sample pools
        console.log('\n💰 SAMPLE POOL PRICE DATA:');

        const samples = enrichedPools.slice(0, 5);
        samples.forEach((pool, i) => {
            console.log(`\n  Pool ${i + 1}: ${pool.poolAddress} (${pool.dex})`);
            console.log(`    Tokens: ${pool.baseMint?.slice(0, 8)}... / ${pool.quoteMint?.slice(0, 8)}...`);
            console.log(`    X Reserve: ${pool.xReserve} (${pool.xSymbol || pool.baseToken?.symbol || 'unknown'})`);
            console.log(`    Y Reserve: ${pool.yReserve} (${pool.ySymbol || pool.quoteToken?.symbol || 'unknown'})`);

            // Try multiple fields for decimals
            const xDecimals = pool.xDecimals ?? pool.baseDecimals ?? pool.baseToken?.decimals;
            const yDecimals = pool.yDecimals ?? pool.quoteDecimals ?? pool.quoteToken?.decimals;

            console.log(`    X Decimals: ${xDecimals ?? 'N/A'}`);
            console.log(`    Y Decimals: ${yDecimals ?? 'N/A'}`);

            // Calculate and show prices if possible
            if (pool.xReserve && pool.yReserve && xDecimals !== undefined && yDecimals !== undefined) {
                const xReserveDecimal = new Decimal(pool.xReserve);
                const yReserveDecimal = new Decimal(pool.yReserve);
                const xAdjusted = xReserveDecimal.div(new Decimal(10).pow(xDecimals));
                const yAdjusted = yReserveDecimal.div(new Decimal(10).pow(yDecimals));

                if (xAdjusted.gt(0) && yAdjusted.gt(0)) {
                    const priceXtoY = yAdjusted.div(xAdjusted);
                    const priceYtoX = xAdjusted.div(yAdjusted);
                    console.log(`    Price X→Y: ${priceXtoY.toFixed(8)}`);
                    console.log(`    Price Y→X: ${priceYtoX.toFixed(8)}`);
                }
            }
            console.log(`    Reserve Source: ${pool._reserveSource || 'unknown'}`);
        });

        // Show token pair diversity
        console.log('\n🔗 TOKEN PAIR ANALYSIS:');
        const tokenPairs = new Set();
        const uniqueTokens = new Set();

        enrichedPools.forEach(pool => {
            if (pool.baseMint && pool.quoteMint) {
                uniqueTokens.add(pool.baseMint);
                uniqueTokens.add(pool.quoteMint);
                const pair = [pool.baseMint, pool.quoteMint].sort().join('-');
                tokenPairs.add(pair);
            }
        });

        console.log(`  Unique tokens: ${uniqueTokens.size}`);
        console.log(`  Unique pairs: ${tokenPairs.size}`);
        console.log(`  Pool density: ${(enrichedPools.length / tokenPairs.size).toFixed(2)} pools per pair`);

        // Check for specific important tokens
        const SOL_MINT = "So11111111111111111111111111111111111111112";
        const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

        const solPools = enrichedPools.filter(p =>
            p.baseMint === SOL_MINT || p.quoteMint === SOL_MINT
        );
        const usdcPools = enrichedPools.filter(p =>
            p.baseMint === USDC_MINT || p.quoteMint === USDC_MINT
        );

        console.log(`  SOL pools: ${solPools.length}`);
        console.log(`  USDC pools: ${usdcPools.length}`);

        // Show price consistency across DEXes for SOL/USDC if available
        const solUsdcPools = enrichedPools.filter(p =>
            (p.baseMint === SOL_MINT && p.quoteMint === USDC_MINT) ||
            (p.baseMint === USDC_MINT && p.quoteMint === SOL_MINT)
        );

        if (solUsdcPools.length > 0) {
            console.log(`\n💱 SOL/USDC PRICE COMPARISON (${solUsdcPools.length} pools):`);
            solUsdcPools.forEach(pool => {
                const isSolBase = pool.baseMint === SOL_MINT;
                const solReserve = isSolBase ? pool.xReserve : pool.yReserve;
                const usdcReserve = isSolBase ? pool.yReserve : pool.xReserve;
                const solDecimals = isSolBase ? pool.xDecimals : pool.yDecimals;
                const usdcDecimals = isSolBase ? pool.yDecimals : pool.xDecimals;

                if (solReserve && usdcReserve && solDecimals !== undefined && usdcDecimals !== undefined) {
                    const solAdjusted = new Decimal(solReserve).div(new Decimal(10).pow(solDecimals));
                    const usdcAdjusted = new Decimal(usdcReserve).div(new Decimal(10).pow(usdcDecimals));

                    if (solAdjusted.gt(0) && usdcAdjusted.gt(0)) {
                        const solPrice = usdcAdjusted.div(solAdjusted);
                        console.log(`    ${pool.dex}: $${solPrice.toFixed(4)} SOL (${pool.poolAddress.slice(0, 8)}...)`);
                    }
                }
            });
        }

        console.log('\n' + '='.repeat(80));

        // SIMPLIFIED TRIANGULAR ARBITRAGE: Use unified engine instead of complex inline implementation
        if (process.env.FULL_RUN || process.env.RUN_TRIANGULAR) {
            console.log('\n🔍 Starting unified triangular arbitrage engine...');

            const inputSol = Number(process.env.INPUT_SOL) || 10;
            const minProfitPct = Number(process.env.MIN_PROFIT_PCT) || 0.1;
            const maxRoutes = Number(process.env.MAX_ROUTES) || 5;

            console.log(`⚙️  Config: ${inputSol} SOL input, ${minProfitPct}% min profit, ${maxRoutes} max routes`);

            try {
                // SOL and USDC mints
                const SOL_MINT = "So11111111111111111111111111111111111111112";
                const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

                // Intermediate token candidates (you can expand this list)
                const intermediateTokens = [
                    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
                    "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",  // JUP
                    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",  // mSOL
                    // Add more intermediate tokens as needed
                ];

                // Convert input SOL to atomic units
                const inputSolAtomic = humanToAtomic(inputSol, 9).toString();

                // Use DLMM-safe triangular engine
                const routes = await findTriangularArbitrageUnified({
                    processor,
                    pools: enriched.filter(p => p._enriched), // Only use successfully enriched pools
                    tokenA: SOL_MINT,
                    tokenBList: intermediateTokens,
                    tokenC: USDC_MINT,
                    inputAAtomic: inputSolAtomic,
                    opts: {
                        minProfitPct: minProfitPct,
                        maxResults: maxRoutes
                    }
                });

                console.log(`\n🔁 DLMM-safe triangular routes found: ${routes.length}`);

                if (routes.length > 0) {
                    console.log('✨ Top profitable routes:');
                    routes.slice(0, 3).forEach((route, i) => {
                        const profitPct = parseFloat(route.profit?.profitPct || 0);
                        const profitSOL = atomicToHuman(route.profit?.profitAtomic || 0, 9);
                        console.log(`   ${i + 1}. ${profitPct.toFixed(4)}% profit (${profitSOL.toFixed(6)} SOL)`);
                        console.log(`      Route: SOL → ${route.tokenB} → USDC → SOL`);
                        console.log(`      Score: ${route.score}`);
                        console.log(`      Pools: ${route.pools?.leg1} → ${route.pools?.leg2} → ${route.pools?.leg3}`);
                    });

                    // Simulation test with first route
                    const best = routes[0];
                    console.log('\n🧪 Route details for best opportunity:');
                    console.log(`   Input: ${atomicToHuman(best.amounts?.inputAAtomic || 0, 9).toFixed(6)} SOL`);
                    console.log(`   Leg1: ${atomicToHuman(best.amounts?.leg1OutBAtomic || 0, 9).toFixed(6)} tokens`);
                    console.log(`   Leg2: ${atomicToHuman(best.amounts?.leg2OutCAtomic || 0, 6).toFixed(6)} USDC`);
                    console.log(`   Final: ${atomicToHuman(best.amounts?.finalAAtomic || 0, 9).toFixed(6)} SOL`);
                } else {
                    console.log('💭 No profitable routes found with current thresholds');
                    console.log(`   Try lowering MIN_PROFIT_PCT (current: ${minProfitPct}%) or increasing pool liquidity`);
                }

                // Flashloan prep if builder available
                if (routes.length > 0 && flashloanSwaps && typeof flashloanSwaps.kaminoFlashloanBuilder === 'function') {
                    console.log('\n⚡ Flashloan builder available – wire executeArb with the best route when ready.');
                } else {
                    console.log('\n⚠️  Flashloan builder not available in this run; scanned through to route discovery.');
                }

            } catch (err) {
                console.error('❌ Unified triangular engine error:', err.message || err);
            }
        }
    })().catch(console.error);
}
//. ❌ Unified triangular engine

/*
// 8) Sort results by profit in SOL, descending
results.sort((a, b) => {
    const pa = toDecimal(a.profit.sol || 0);
    const pb = toDecimal(b.profit.sol || 0);
    return pb.comparedTo(pa);
});
*/

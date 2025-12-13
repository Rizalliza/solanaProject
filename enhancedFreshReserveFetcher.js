// ============================================================================
// COMPLETE ENHANCED BATCH FETCHER - All DEXes Working
// ============================================================================
// Supports: Meteora DLMM, Orca Whirlpool, Raydium (CPMM/CLMM/AMM)
// With fallbacks for each DEX
// ============================================================================

const https = require('https');
const { Connection, PublicKey } = require('@solana/web3.js');
const { CONSOLIDATED_DEX_ENDPOINTS } = require('./dexEndpoints.js');

const FETCH_TIMEOUT = 15000; // 15 seconds
const PARALLEL_BATCH_SIZE = 10;

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function fetchJsonWithTimeout(url, timeout = FETCH_TIMEOUT) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`Timeout after ${timeout}ms`));
        }, timeout);

        https.get(url, res => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                clearTimeout(timer);
                try {
                    resolve(JSON.parse(data));
                } catch (e) {
                    resolve({ error: data });
                }
            });
        }).on('error', err => {
            clearTimeout(timer);
            reject(err);
        });
    });
}

function normalizeAddress(address) {
    if (!address) return null;
    if (address.toBase58) return address.toBase58();
    return address.toString().trim();
}

// ============================================================================
// ENHANCED BATCH DEX CACHE - Integrated
// ============================================================================

class EnhancedBatchDexCache {
    constructor() {
        this.meteoraPools = null;
        this.raydiumPools = null;
        this.orcaPools = null;
        this.lastFetch = {};
    }

    async fetchAllMeteoraPools() {
        const cacheKey = 'meteora';
        const now = Date.now();

        if (this.meteoraPools && this.lastFetch[cacheKey] && (now - this.lastFetch[cacheKey] < 60000)) {
            console.log('💾 Using cached Meteora data');
            return this.meteoraPools;
        }

        console.log('🌐 Fetching ALL Meteora pools (one-time)...');

        try {
            const url = 'https://dlmm-api.meteora.ag/pair/all';
            const allPairs = await fetchJsonWithTimeout(url, FETCH_TIMEOUT);

            if (!Array.isArray(allPairs)) {
                throw new Error('Invalid Meteora API response');
            }

            this.meteoraPools = new Map();

            for (const pair of allPairs) {
                if (pair.address) {
                    const addr = normalizeAddress(pair.address);
                    this.meteoraPools.set(addr, pair);
                }
            }

            this.lastFetch[cacheKey] = now;
            console.log(`✅ Cached ${this.meteoraPools.size} Meteora pools\n`);

            return this.meteoraPools;
        } catch (err) {
            console.error('❌ Failed to fetch Meteora pools:', err.message);
            return new Map();
        }
    }

    async fetchAllRaydiumPools() {
        const cacheKey = 'raydium';
        const now = Date.now();

        if (this.raydiumPools && this.lastFetch[cacheKey] && (now - this.lastFetch[cacheKey] < 60000)) {
            console.log('💾 Using cached Raydium data');
            return this.raydiumPools;
        }

        console.log('🌐 Fetching ALL Raydium pools (one-time)...');

        try {
            const url = CONSOLIDATED_DEX_ENDPOINTS?.raydium?.api_v3?.poolsList
                || 'https://api-v3.raydium.io/pools/info/list';
            const response = await fetchJsonWithTimeout(url, FETCH_TIMEOUT);

            if (!response.data || !Array.isArray(response.data)) {
                throw new Error('Invalid Raydium API response');
            }

            this.raydiumPools = new Map();

            for (const pool of response.data) {
                const addr = normalizeAddress(pool.id || pool.ammId || pool.poolId);
                if (addr) {
                    this.raydiumPools.set(addr, pool);
                }
            }

            this.lastFetch[cacheKey] = now;
            console.log(`✅ Cached ${this.raydiumPools.size} Raydium pools\n`);

            return this.raydiumPools;
        } catch (err) {
            console.error('❌ Failed to fetch Raydium pools:', err.message);
            return new Map();
        }
    }

    async fetchAllOrcaPools() {
        const cacheKey = 'orca';
        const now = Date.now();

        if (this.orcaPools && this.lastFetch[cacheKey] && (now - this.lastFetch[cacheKey] < 60000)) {
            console.log('💾 Using cached Orca data');
            return this.orcaPools;
        }

        console.log('🌐 Fetching ALL Orca pools (one-time)...');

        try {
            const url = 'https://api.mainnet.orca.so/v1/whirlpool/list';
            const response = await fetchJsonWithTimeout(url, FETCH_TIMEOUT);

            if (!response.whirlpools || !Array.isArray(response.whirlpools)) {
                throw new Error('Invalid Orca API response');
            }

            this.orcaPools = new Map();

            for (const pool of response.whirlpools) {
                const addr = normalizeAddress(
                    pool.address || pool.whirlpoolAddress || pool.poolAddress
                );
                if (addr) {
                    this.orcaPools.set(addr, pool);
                }
            }

            this.lastFetch[cacheKey] = now;
            console.log(`✅ Cached ${this.orcaPools.size} Orca pools\n`);

            return this.orcaPools;
        } catch (err) {
            console.error('❌ Failed to fetch Orca pools:', err.message);
            return new Map();
        }
    }

    getPoolData(address, dex) {
        const dexLower = (dex || '').toLowerCase();
        const normalizedAddr = normalizeAddress(address);

        if (dexLower.includes('meteora') && this.meteoraPools) {
            return this.meteoraPools.get(normalizedAddr);
        }

        if (dexLower.includes('raydium') && this.raydiumPools) {
            return this.raydiumPools.get(normalizedAddr);
        }

        if (dexLower.includes('orca') && this.orcaPools) {
            return this.orcaPools.get(normalizedAddr);
        }

        return null;
    }
}

// ============================================================================
// ENHANCED FRESH RESERVE FETCHER - Main Class
class EnhancedFreshReserveFetcher {
    constructor(options = {}) {
        const endpoint = process.env.SOLANA_RPC_URL ||
            process.env.ALCHEMY_RPC_URL ||
            process.env.QUIKNODE_RPC_ENDPOINT ||
            'https://api.mainnet-beta.solana.com';
        this.connection = new Connection(endpoint, 'confirmed');
        this.cache = new EnhancedBatchDexCache();
        this.meteoraPools = null;
        this.raydiumPools = null;
        this.orcaPools = null;
        this.lastFetch = {};
        this.stats = {
            apiSuccess: 0,
            apiFailed: 0,
            rpcSuccess: 0,
            rpcFailed: 0,
            cached: 0
        };
    }

    getCurrentConnection() {
        return this.connection;
    }
    async fetchAllMeteoraPools() {
        const cacheKey = 'meteora';
        const now = Date.now();

        if (this.meteoraPools && this.lastFetch[cacheKey] && (now - this.lastFetch[cacheKey] < 60000)) {
            console.log('💾 Using cached Meteora data');
            return this.meteoraPools;
        }

        console.log('🌐 Fetching ALL Meteora pools (one-time)...');

        try {
            const url = 'https://dlmm-api.meteora.ag/pair/all';
            const allPairs = await fetchJsonWithTimeout(url, FETCH_TIMEOUT);

            if (!Array.isArray(allPairs)) {
                throw new Error('Invalid Meteora API response');
            }

            this.meteoraPools = new Map();

            for (const pair of allPairs) {
                if (pair.address) {
                    const addr = normalizeAddress(pair.address);
                    this.meteoraPools.set(addr, pair);
                }
            }

            this.lastFetch[cacheKey] = now;
            console.log(`✅ Cached ${this.meteoraPools.size} Meteora pools\n`);

            return this.meteoraPools;
        } catch (err) {
            console.error('❌ Failed to fetch Meteora pools:', err.message);
            return new Map();
        }
    }

    async fetchAllRaydiumPools() {
        const cacheKey = 'raydium';
        const now = Date.now();

        if (this.raydiumPools && this.lastFetch[cacheKey] && (now - this.lastFetch[cacheKey] < 60000)) {
            console.log('💾 Using cached Raydium data');
            return this.raydiumPools;
        }

        console.log('🌐 Fetching ALL Raydium pools (one-time)...');

        try {
            // Raydium V3 API - gets all pool types
            const url = CONSOLIDATED_DEX_ENDPOINTS?.raydium?.api_v3?.poolsList
                || 'https://api-v3.raydium.io/pools/info/list';
            const response = await fetchJsonWithTimeout(url, FETCH_TIMEOUT);

            if (!response.data || !Array.isArray(response.data)) {
                throw new Error('Invalid Raydium API response');
            }

            this.raydiumPools = new Map();

            for (const pool of response.data) {
                // Try multiple ID fields
                const addr = normalizeAddress(pool.id || pool.ammId || pool.poolId);
                if (addr) {
                    this.raydiumPools.set(addr, pool);
                }
            }

            this.lastFetch[cacheKey] = now;
            console.log(`✅ Cached ${this.raydiumPools.size} Raydium pools\n`);

            return this.raydiumPools;
        } catch (err) {
            console.error('❌ Failed to fetch Raydium pools:', err.message);
            return new Map();
        }
    }

    async fetchAllOrcaPools() {
        const cacheKey = 'orca';
        const now = Date.now();

        if (this.orcaPools && this.lastFetch[cacheKey] && (now - this.lastFetch[cacheKey] < 60000)) {
            console.log('💾 Using cached Orca data');
            return this.orcaPools;
        }

        console.log('🌐 Fetching ALL Orca pools (one-time)...');

        try {
            const url = 'https://api.mainnet.orca.so/v1/whirlpool/list';
            const response = await fetchJsonWithTimeout(url, FETCH_TIMEOUT);

            if (!response.whirlpools || !Array.isArray(response.whirlpools)) {
                throw new Error('Invalid Orca API response');
            }

            this.orcaPools = new Map();

            for (const pool of response.whirlpools) {
                // Try multiple address fields
                const addr = normalizeAddress(
                    pool.address || pool.whirlpoolAddress || pool.poolAddress
                );
                if (addr) {
                    this.orcaPools.set(addr, pool);
                }
            }

            this.lastFetch[cacheKey] = now;
            console.log(`✅ Cached ${this.orcaPools.size} Orca pools\n`);

            return this.orcaPools;
        } catch (err) {
            console.error('❌ Failed to fetch Orca pools:', err.message);
            return new Map();
        }
    }

    getPoolData(address, dex) {
        const dexLower = (dex || '').toLowerCase();
        const normalizedAddr = normalizeAddress(address);

        if (dexLower.includes('meteora') && this.meteoraPools) {
            return this.meteoraPools.get(normalizedAddr);
        }

        if (dexLower.includes('raydium') && this.raydiumPools) {
            return this.raydiumPools.get(normalizedAddr);
        }

        if (dexLower.includes('orca') && this.orcaPools) {
            return this.orcaPools.get(normalizedAddr);
        }

        return null;
    }

    async preloadDexData(dexList = ['meteora', 'raydium', 'orca']) {
        console.log('╔════════════════════════════════════════════════════════════════╗');
        console.log('║   🚀 Pre-loading ALL DEX Data (One-Time)                      ║');
        console.log('╚════════════════════════════════════════════════════════════════╝\n');

        const start = Date.now();
        const promises = [];

        if (dexList.includes('meteora')) {
            promises.push(this.cache.fetchAllMeteoraPools());
        }

        if (dexList.includes('raydium')) {
            promises.push(this.cache.fetchAllRaydiumPools());
        }

        if (dexList.includes('orca')) {
            promises.push(this.cache.fetchAllOrcaPools());
        }

        await Promise.all(promises);

        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        console.log(`✅ Pre-load complete in ${elapsed}s\n`);
    }

    // ========================================================================
    // METEORA DIRECT FALLBACK
    // ========================================================================

    async fetchMeteoraPoolDirect(address) {
        try {
            const url = `https://dlmm-api.meteora.ag/pair/${address}`;
            const pair = await fetchJsonWithTimeout(url, 5000);

            if (pair && !pair.error && pair.reserve_x_amount && pair.reserve_y_amount) {
                return {
                    xReserve: pair.reserve_x_amount.toString(),
                    yReserve: pair.reserve_y_amount.toString(),
                    liquidityX: pair.reserve_x_amount.toString(),
                    liquidityY: pair.reserve_y_amount.toString(),
                    source: 'meteora-api-direct',
                    cached: false
                };
            }
        } catch (err) {
            // Silent fail
        }
        return null;
    }

    // ========================================================================
    // RAYDIUM DIRECT FALLBACK
    // ========================================================================

    async fetchRaydiumPoolDirect(address) {
        try {
            // Try V3 API single pool endpoint
            const base = CONSOLIDATED_DEX_ENDPOINTS?.raydium?.api_v3?.base
                || 'https://api-v3.raydium.io';
            const url = `${base}/pools/info/ids?ids=${address}`;
            const response = await fetchJsonWithTimeout(url, 5000);

            if (response && response.data && Array.isArray(response.data) && response.data[0]) {
                const pool = response.data[0];

                // Try multiple reserve field names
                const xReserve = pool.mintAmountA
                    || pool.baseReserve
                    || pool.tokenAAmount
                    || pool.reserve0;

                const yReserve = pool.mintAmountB
                    || pool.quoteReserve
                    || pool.tokenBAmount
                    || pool.reserve1;

                if (xReserve && yReserve) {
                    return {
                        xReserve: xReserve.toString(),
                        yReserve: yReserve.toString(),
                        liquidityX: xReserve.toString(),
                        liquidityY: yReserve.toString(),
                        source: 'raydium-api-direct',
                        cached: false
                    };
                }
            }
        } catch (err) {
            // Silent fail
        }
        return null;
    }

    // ========================================================================
    // ORCA DIRECT FALLBACK
    // ========================================================================

    async fetchOrcaPoolDirect(address) {
        try {
            const url = `https://api.mainnet.orca.so/v1/whirlpool/${address}`;
            const pool = await fetchJsonWithTimeout(url, 5000);

            if (pool && pool.tokenA && pool.tokenB) {
                const xReserve = pool.tokenA.reserve || pool.tokenA.amount;
                const yReserve = pool.tokenB.reserve || pool.tokenB.amount;

                if (xReserve && yReserve) {
                    return {
                        xReserve: xReserve.toString(),
                        yReserve: yReserve.toString(),
                        liquidityX: xReserve.toString(),
                        liquidityY: yReserve.toString(),
                        source: 'orca-api-direct',
                        cached: false
                    };
                }
            }
        } catch (err) {
            // Silent fail
        }
        return null;
    }

    // ========================================================================
    // MAIN FETCH FUNCTION
    // ========================================================================

    async fetchPoolReserves(pool) {
        const address = pool.poolAddress || pool.address || pool.id;
        const dex = (pool.dex || '').toLowerCase();

        // ====================================================================
        // STEP 1: RAYDIUM ALWAYS USES API (never cache)
        // ====================================================================
        if (dex.includes('raydium')) {
            const direct = await this.fetchRaydiumPoolDirect(address);
            if (direct) {
                this.stats.apiSuccess++;
                return direct;
            } else {
                this.stats.apiFailed++;
                return null;
            }
        }

        // ====================================================================
        // STEP 2: Other DEXes try cache first, then API fallback
        // ====================================================================
        const cachedData = this.cache.getPoolData(address, dex);

        if (cachedData) {
            this.stats.cached++;

            // METEORA extraction
            if (dex.includes('meteora')) {
                const xReserve = cachedData.reserve_x_amount || cachedData.reserveX;
                const yReserve = cachedData.reserve_y_amount || cachedData.reserveY;

                if (xReserve && yReserve) {
                    return {
                        xReserve: xReserve.toString(),
                        yReserve: yReserve.toString(),
                        liquidityX: xReserve.toString(),
                        liquidityY: yReserve.toString(),
                        source: 'cache-meteora',
                        cached: true
                    };
                }
            }

            // ORCA extraction
            if (dex.includes('orca')) {
                const xReserve = cachedData.tokenA?.reserve
                    || cachedData.tokenAReserve
                    || cachedData.liquidity?.tokenA
                    || cachedData.reserveA;

                const yReserve = cachedData.tokenB?.reserve
                    || cachedData.tokenBReserve
                    || cachedData.liquidity?.tokenB
                    || cachedData.reserveB;

                if (xReserve && yReserve) {
                    return {
                        xReserve: xReserve.toString(),
                        yReserve: yReserve.toString(),
                        liquidityX: xReserve.toString(),
                        liquidityY: yReserve.toString(),
                        source: 'cache-orca',
                        cached: true
                    };
                }
            }
        }

        // ====================================================================
        // STEP 2: Cache miss - try direct API for each DEX
        // ====================================================================

        if (dex.includes('meteora')) {
            const direct = await this.fetchMeteoraPoolDirect(address);
            if (direct) {
                this.stats.apiSuccess++;
                return direct;
            }
        }

        if (dex.includes('raydium')) {
            const direct = await this.fetchRaydiumPoolDirect(address);
            if (direct) {
                this.stats.apiSuccess++;
                return direct;
            }
        }

        if (dex.includes('orca')) {
            const direct = await this.fetchOrcaPoolDirect(address);
            if (direct) {
                this.stats.apiSuccess++;
                return direct;
            }
        }

        // ====================================================================
        // STEP 3: Last resort - RPC fallback (heuristic extraction)
        // ====================================================================

        try {
            const rpcData = await this.fetchFromRPC(address, pool);
            if (rpcData && rpcData.xReserve && rpcData.yReserve) {
                this.stats.rpcSuccess++;
                return rpcData;
            }
        } catch (err) {
            this.stats.rpcFailed++;
        }

        this.stats.apiFailed++;
        return null;
    }

    async fetchFromRPC(address, pool) {
        try {
            const pubkey = new PublicKey(address);
            const accountInfo = await this.connection.getAccountInfo(pubkey);

            if (!accountInfo || !accountInfo.data) {
                return null;
            }

            const data = accountInfo.data;

            if (data.length > 100) {
                try {
                    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

                    // Scan for large u64 values (likely reserves)
                    const candidates = [];
                    for (let i = 0; i < Math.min(data.length - 8, 500); i += 8) {
                        try {
                            const val = view.getBigUint64(i, true);
                            if (val > 1000000n && val < 1000000000000000n) {
                                candidates.push(val.toString());
                            }
                        } catch (e) {
                            // Skip
                        }
                    }

                    if (candidates.length >= 2) {
                        candidates.sort((a, b) => BigInt(b) - BigInt(a));

                        return {
                            xReserve: candidates[0],
                            yReserve: candidates[1],
                            liquidityX: candidates[0],
                            liquidityY: candidates[1],
                            source: 'rpc-heuristic',
                            warning: 'Heuristic extraction - may be inaccurate'
                        };
                    }
                } catch (e) {
                    // Extraction failed
                }
            }

            return null;
        } catch (err) {
            return null;
        }
    }

    // ========================================================================
    // BATCH ENRICHMENT
    // ========================================================================

    async batchEnrichPools(pools) {
        if (!Array.isArray(pools)) {
            console.warn('⚠️  batchEnrichPools received non-array input; skipping.');
            return pools || [];
        }
        console.log('╔════════════════════════════════════════════════════════════════╗');
        console.log('║   ⚡ Batch Enriching Pools (Parallel + Fallbacks)             ║');
        console.log('╚════════════════════════════════════════════════════════════════╝\n');

        const start = Date.now();
        const enriched = [];

        for (let i = 0; i < pools.length; i += PARALLEL_BATCH_SIZE) {
            const batch = pools.slice(i, i + PARALLEL_BATCH_SIZE);

            console.log(`⚡ Processing batch ${Math.floor(i / PARALLEL_BATCH_SIZE) + 1}/${Math.ceil(pools.length / PARALLEL_BATCH_SIZE)} (${batch.length} pools)...`);

            const promises = batch.map(async (pool) => {
                try {
                    const reserves = await this.fetchPoolReserves(pool);

                    if (reserves && reserves.xReserve && reserves.yReserve) {
                        const addr = pool.poolAddress || pool.address || pool.id;
                        console.log(`  ✅ ${addr.substring(0, 15)}... (${reserves.source})`);

                        return {
                            ...pool,
                            xReserve: reserves.xReserve,
                            yReserve: reserves.yReserve,
                            liquidityX: reserves.liquidityX || reserves.xReserve,
                            liquidityY: reserves.liquidityY || reserves.yReserve,
                            _reserveSource: reserves.source,
                            _enriched: true
                        };
                    }

                    const addr = pool.poolAddress || pool.address || pool.id;
                    // Only log "not found" in debug mode to reduce noise
                    if (process.env.DEBUG_ENRICHMENT) {
                        console.log(`  ❌ ${addr.substring(0, 15)}... (not found)`);
                    }
                    return pool;
                } catch (err) {
                    const addr = pool.poolAddress || pool.address || pool.id;
                    console.log(`  ⚠️  ${addr.substring(0, 15)}... (error: ${err.message})`);
                    return pool;
                }
            });

            const batchResults = await Promise.all(promises);
            enriched.push(...batchResults);

            if (i + PARALLEL_BATCH_SIZE < pools.length) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }

        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        const successCount = enriched.filter(p => p._enriched).length;
        const notFoundCount = pools.length - successCount;

        // Calculate DEX breakdown
        const dexBreakdown = {};
        enriched.forEach(pool => {
            if (pool._enriched) {
                const dex = pool.dex || 'unknown';
                dexBreakdown[dex] = (dexBreakdown[dex] || 0) + 1;
            }
        });

        console.log(`\n✅ Batch enrichment complete in ${elapsed}s`);
        console.log(`   ✅ Success: ${successCount}/${pools.length} pools (${((successCount / pools.length) * 100).toFixed(1)}%)`);

        if (Object.keys(dexBreakdown).length > 0) {
            console.log(`   📊 Enriched by DEX: ${Object.entries(dexBreakdown)
                .map(([dex, count]) => `${dex}:${count}`).join(', ')}`);
        }

        if (notFoundCount > 0) {
            console.log(`   ❌ Not found: ${notFoundCount} pools (likely inactive/delisted)`);
        }
        console.log(`   💡 Use DEBUG_ENRICHMENT=1 to see individual "not found" details\n`);

        return enriched;
    }

    // ========================================================================
    // STATS
    // ========================================================================

    getStats() {
        const total = this.stats.cached + this.stats.apiSuccess + this.stats.rpcSuccess + this.stats.apiFailed + this.stats.rpcFailed;

        return {
            ...this.stats,
            total,
            cacheHitRate: total > 0 ? ((this.stats.cached / total) * 100).toFixed(1) + '%' : '0%'
        };
    }

    printStats() {
        const stats = this.getStats();

        console.log('╔════════════════════════════════════════════════════════════════╗');
        console.log('║   📊 Fetch Statistics                                          ║');
        console.log('╚════════════════════════════════════════════════════════════════╝\n');

        console.log('  From Cache:     ', stats.cached);
        console.log('  From API Direct:', stats.apiSuccess);
        console.log('  From RPC:       ', stats.rpcSuccess);
        console.log('  Failed:         ', stats.apiFailed + stats.rpcFailed);
        console.log('  Cache Hit Rate: ', stats.cacheHitRate);
        console.log();
    }

    /**
     * Enrich a single pool with reserves (wrapper used by arbFlow runner)
     */
    async enrichPoolWithReserves(pool) {
        if (!pool) return pool;
        const reserves = await this.fetchPoolReserves(pool);
        if (reserves && reserves.xReserve && reserves.yReserve) {
            return {
                ...pool,
                // New format
                xReserve: reserves.xReserve,
                yReserve: reserves.yReserve,
                liquidityX: reserves.liquidityX || reserves.xReserve,
                liquidityY: reserves.liquidityY || reserves.yReserve,
                // Legacy format (for arbFlow compatibility)
                reserveA: reserves.xReserve,
                reserveB: reserves.yReserve,
                baseReserve: reserves.xReserve,
                quoteReserve: reserves.yReserve,
                // Metadata
                _reserveSource: reserves.source || 'live',
                _freshTimestamp: Date.now(),
                _enriched: true  // ✅ Add this flag that arbFlow expects
            };
        }
        return pool;
    }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
    EnhancedFreshReserveFetcher,
    EnhancedBatchDexCache
};

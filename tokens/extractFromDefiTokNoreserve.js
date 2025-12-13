/**
 * EXTRACT RESERVES FROM DEFI TOK TOKENS
 * 
 * Maps defiTok.js token data to PoolManager/PoolRegistry format
 * NO hardcoded reserves - calculates from live DEX data ratios
 */

const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');
const { TOKEN_DECIMALS, getTokenDecimals } = require('../defiTokDecimal.js');
const PoolManager = require('../PoolManager.js');
const PoolAddressRegistry = require('../PoolAddressRegistry.js');

Decimal.set({ precision: 60, rounding: Decimal.ROUND_FLOOR });

class DefiTokReserveExtractor {
    constructor(opts = {}) {
        this.pools = [];
        this.tokenDecimals = TOKEN_DECIMALS;
        this.poolManager = new PoolManager(opts.poolManager || {});
        this.minLiquidity = opts.minLiquidity || 750000; // $750K minimum
    }

    /**
     * Get token info from defiTokDecimal.js with fallbacks
     */
    getTokenInfo(mint) {
        const tokenInfo = this.tokenDecimals[mint];
        if (tokenInfo) {
            return tokenInfo;
        }

        // Common fallbacks for major tokens
        const commonTokens = {
            'So11111111111111111111111111111111111111112': { decimals: 9, symbol: 'SOL' },
            'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { decimals: 6, symbol: 'USDC' },
            'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': { decimals: 6, symbol: 'USDT' }
        };

        return commonTokens[mint] || { decimals: 9, symbol: 'UNKNOWN' };
    }

    /**
     * Fetch live DEX data for reserve extraction - NO hardcoded values
     */
    async fetchLiveDexData() {
        const allPools = [];

        try {
            // Fetch from all DEXes with liquidity filter
            const [raydiumPools, meteoraPools, orcaPools] = await Promise.all([
                this.fetchRaydiumPools(),
                this.fetchMeteoraPoolsAllTypes(),
                this.fetchOrcaPools()
            ]);

            allPools.push(...raydiumPools);
            allPools.push(...meteoraPools);
            allPools.push(...orcaPools);

            console.log(`📊 Fetched ${allPools.length} pools from all DEXes above $${this.minLiquidity.toLocaleString()}`);
            return allPools;

        } catch (error) {
            console.error('Failed to fetch live DEX data:', error.message);
            return [];
        }
    }

    /**
     * Fetch Raydium CPMM pools
     */
    async fetchRaydiumPools() {
        try {
            const response = await fetch('https://api.raydium.io/v2/sdk/liquidity/mainnet.json');
            if (!response.ok) return [];

            const data = await response.json();
            const pools = data.official.concat(data.unOfficial || []);
            const validPools = [];

            for (const pool of pools) {
                if ((pool.tvl || 0) < this.minLiquidity) continue;

                const rawPool = {
                    poolAddress: pool.id,
                    dex: 'raydium',
                    poolType: 'cpmm',
                    baseMint: pool.baseMint,
                    quoteMint: pool.quoteMint,
                    xReserve: pool.baseReserve,
                    yReserve: pool.quoteReserve,
                    baseSymbol: pool.baseToken?.symbol,
                    quoteSymbol: pool.quoteToken?.symbol,
                    baseDecimals: pool.baseToken?.decimals,
                    quoteDecimals: pool.quoteToken?.decimals,
                    fee: pool.feeRate,
                    tvl: pool.tvl,
                    raw: pool
                };

                const processed = this.poolManager.processPool(rawPool);
                if (processed.valid) {
                    validPools.push(processed.pool);
                }
            }

            console.log(`✅ Raydium CPMM: ${validPools.length} pools`);
            return validPools;

        } catch (error) {
            console.error('Raydium fetch error:', error.message);
            return [];
        }
    }

    /**
     * Fetch Meteora pools (DLMM + CPMM)
     */
    async fetchMeteoraPoolsAllTypes() {
        const validPools = [];

        try {
            // DLMM pools
            const dlmmResponse = await fetch('https://dlmm-api.meteora.ag/pair/all');
            if (dlmmResponse.ok) {
                const dlmmPools = await dlmmResponse.json();

                for (const pool of dlmmPools) {
                    if ((pool.liquidity_in_usd || 0) < this.minLiquidity) continue;

                    const rawPool = {
                        poolAddress: pool.address,
                        dex: 'meteora',
                        poolType: 'dlmm',
                        baseMint: pool.mint_x,
                        quoteMint: pool.mint_y,
                        baseSymbol: pool.mint_x_symbol,
                        quoteSymbol: pool.mint_y_symbol,
                        baseDecimals: pool.mint_x_decimals,
                        quoteDecimals: pool.mint_y_decimals,
                        fee: pool.base_fee_percentage / 10000,
                        tvl: pool.liquidity_in_usd,
                        activeBin: pool.active_bin,
                        binStep: pool.bin_step,
                        raw: pool
                    };

                    const processed = this.poolManager.processPool(rawPool);
                    if (processed.valid) {
                        validPools.push(processed.pool);
                    }
                }
            }

            // CPMM pools
            const cpmmResponse = await fetch('https://amm-v2.meteora.ag/pools');
            if (cpmmResponse.ok) {
                const cpmmPools = await cpmmResponse.json();

                for (const pool of cpmmPools) {
                    if ((pool.pool_tvl || 0) < this.minLiquidity) continue;

                    const rawPool = {
                        poolAddress: pool.pool_address,
                        dex: 'meteora',
                        poolType: 'cpmm',
                        baseMint: pool.token_a_mint,
                        quoteMint: pool.token_b_mint,
                        baseSymbol: pool.token_a_symbol,
                        quoteSymbol: pool.token_b_symbol,
                        baseDecimals: pool.token_a_decimals,
                        quoteDecimals: pool.token_b_decimals,
                        fee: pool.fee_rate,
                        raw: pool
                    };

                    const processed = this.poolManager.processPool(rawPool);
                    if (processed.valid) {
                        validPools.push(processed.pool);
                    }
                }
            }

            console.log(`✅ Meteora (DLMM+CPMM): ${validPools.length} pools`);
            return validPools;

        } catch (error) {
            console.error('Meteora fetch error:', error.message);
            return [];
        }
    }

    /**
     * Fetch Orca pools (CLMM + CPMM)
     */
    async fetchOrcaPools() {
        const validPools = [];

        try {
            // Whirlpool CLMM
            const clmmResponse = await fetch('https://api.mainnet.orca.so/v1/whirlpool/list');
            if (clmmResponse.ok) {
                const data = await clmmResponse.json();

                for (const pool of data.whirlpools || []) {
                    if ((pool.tvl || 0) < this.minLiquidity) continue;

                    const rawPool = {
                        poolAddress: pool.address,
                        dex: 'orca',
                        poolType: 'clmm',
                        baseMint: pool.tokenA?.mint,
                        quoteMint: pool.tokenB?.mint,
                        baseSymbol: pool.tokenA?.symbol,
                        quoteSymbol: pool.tokenB?.symbol,
                        baseDecimals: pool.tokenA?.decimals,
                        quoteDecimals: pool.tokenB?.decimals,
                        fee: pool.feeRate,
                        sqrtPrice: pool.price?.sqrtPrice,
                        tick: pool.price?.tick,
                        tickSpacing: pool.tickSpacing,
                        raw: pool
                    };

                    const processed = this.poolManager.processPool(rawPool);
                    if (processed.valid) {
                        validPools.push(processed.pool);
                    }
                }
            }

            // Legacy CPMM
            const legacyResponse = await fetch('https://api.mainnet.orca.so/v1/pools/list');
            if (legacyResponse.ok) {
                const data = await legacyResponse.json();

                for (const pool of data.pools || []) {
                    if ((pool.liquidity?.usd || 0) < this.minLiquidity) continue;

                    const rawPool = {
                        poolAddress: pool.address,
                        dex: 'orca',
                        poolType: 'cpmm',
                        baseMint: pool.tokenA?.mint,
                        quoteMint: pool.tokenB?.mint,
                        baseSymbol: pool.tokenA?.symbol,
                        quoteSymbol: pool.tokenB?.symbol,
                        baseDecimals: pool.tokenA?.decimals,
                        quoteDecimals: pool.tokenB?.decimals,
                        fee: pool.feeRate,
                        raw: pool
                    };

                    const processed = this.poolManager.processPool(rawPool);
                    if (processed.valid) {
                        validPools.push(processed.pool);
                    }
                }
            }

            console.log(`✅ Orca (CLMM+CPMM): ${validPools.length} pools`);
            return validPools;

        } catch (error) {
            console.error('Orca fetch error:', error.message);
            return [];
        }
    }

    /**
     * Extract pools using live DEX data - ensures findTriangularArbitrage compliance
     */
    async extractPools(filters = {}) {
        const {
            maxPools = 200,
            includeTokens = ['SOL', 'USDC', 'USDT', 'mSOL', 'jitoSOL'],
            excludeUnknown = true,
            minTvl = this.minLiquidity
        } = filters;

        console.log('🔍 Extracting pools from live DEX data...');
        console.log(`   Min TVL: $${minTvl.toLocaleString()}`);
        console.log(`   Max pools: ${maxPools}`);
        console.log(`   Include tokens: ${includeTokens.join(', ')}`);

        // Fetch live data from all DEXes
        const livePools = await this.fetchLiveDexData();
        const arbitrageReadyPools = [];

        for (const pool of livePools) {
            try {
                // Apply TVL filter
                if ((pool.tvl || 0) < minTvl) continue;

                // Ensure we have token decimals from our authoritative source
                const baseDecimals = getTokenDecimals(pool.baseMint);
                const quoteDecimals = getTokenDecimals(pool.quoteMint);

                if (baseDecimals === null || quoteDecimals === null) continue;

                // Get token symbols from our decimal file
                const baseSymbol = this.getTokenInfo(pool.baseMint).symbol;
                const quoteSymbol = this.getTokenInfo(pool.quoteMint).symbol;

                // Apply token filter
                const hasIncludedToken =
                    includeTokens.includes(baseSymbol) ||
                    includeTokens.includes(quoteSymbol);

                const hasUnknown =
                    baseSymbol === 'UNKNOWN' ||
                    quoteSymbol === 'UNKNOWN';

                if (!hasIncludedToken || (excludeUnknown && hasUnknown)) continue;

                // Transform to EXACT findTriangularArbitrage structure
                const arbitragePool = this.formatForArbitrage(pool, baseDecimals, quoteDecimals, baseSymbol, quoteSymbol);

                if (arbitragePool) {
                    arbitrageReadyPools.push(arbitragePool);
                    if (arbitrageReadyPools.length >= maxPools) break;
                }

            } catch (error) {
                console.warn(`Failed to process pool ${pool.poolAddress}: ${error.message}`);
            }
        }

        console.log(`✅ Extracted ${arbitrageReadyPools.length} arbitrage-ready pools`);
        return arbitrageReadyPools;
    }

    /**
     * Format pool to EXACT findTriangularArbitrage requirements
     */
    formatForArbitrage(pool, baseDecimals, quoteDecimals, baseSymbol, quoteSymbol) {
        // Validate required fields
        if (!pool.poolAddress || !pool.poolType || !pool.dex || !pool.baseMint || !pool.quoteMint) {
            return null;
        }


        // Build EXACT structure expected by findTriangularArbitrage
        const arbitragePool = {
            // Required identification
            poolAddress: pool.poolAddress,
            poolType: pool.poolType,
            dex: pool.dex,

            // Required token structure (EXACT format)
            baseToken: {
                mint: pool.baseMint,
                symbol: baseSymbol,
                decimals: baseDecimals
            },
            quoteToken: {
                mint: pool.quoteMint,
                symbol: quoteSymbol,
                decimals: quoteDecimals
            },

            // Required decimal shortcuts
            baseDecimals: baseDecimals,
            quoteDecimals: quoteDecimals,
            baseMint: pool.baseMint,
            quoteMint: pool.quoteMint,


            // Required fee rate (normalized)
            fee: pool.fee || 0,

            // TVL for filtering
            tvl: pool.tvl,

            // Pool-type specific required fields
            ...(pool.poolType === 'dlmm' && {
                activeBin: pool.activeBin,
                binStep: pool.binStep,
                bins: pool.bins || []
            }),

            ...(pool.poolType === 'clmm' && {
                sqrtPrice: pool.sqrtPrice,
                tick: pool.tick,
                tickSpacing: pool.tickSpacing,
                liquidity: pool.liquidity,
                clmm: pool.clmm || { segments: pool.segments || [] }
            }),

            // Metadata for validation
            _liveReserves: true,
            _arbitrageReady: true,
            _dexNormalized: true,
            _source: `${pool.dex}_api`
        };

        return arbitragePool;
    }

    /**
     * Validate that pool meets findTriangularArbitrage requirements
     */
    validateArbitrageCompliance(pool) {
        const requiredFields = [
            'poolAddress',
            'poolType',
            'dex',
            'baseToken',
            'quoteToken',
            'baseDecimals',
            'quoteDecimals',
            'fee'
        ];

        for (const field of requiredFields) {
            if (pool[field] === undefined || pool[field] === null) {
                console.warn(`Missing required field: ${field}`);
                return false;
            }
        }

        // Validate nested token structure
        if (!pool.baseToken.symbol || !pool.baseToken.decimals || !pool.baseToken.mint) {
            console.warn('Invalid baseToken structure');
            return false;
        }

        if (!pool.quoteToken.symbol || !pool.quoteToken.decimals || !pool.quoteToken.mint) {
            console.warn('Invalid quoteToken structure');
            return false;
        }

        // Validate reserves are not zero
        if (pool.xReserve === '0' || pool.yReserve === '0') {
            console.warn('Zero reserves detected');
            return false;
        }

        // Pool-type specific validation
        if (pool.poolType === 'dlmm') {
            if (!pool.liquidityX || !pool.liquidityY) {
                console.warn('DLMM missing liquidityX/Y');
                return false;
            }
            // bins array should exist (can be empty)
            if (!Array.isArray(pool.bins)) {
                console.warn('DLMM missing bins array');
                return false;
            }
        }

        if (pool.poolType === 'clmm') {
            // clmm object should exist
            if (!pool.clmm) {
                console.warn('CLMM missing clmm object');
                return false;
            }
        }

        return true;
    }

    /**
     * Generate reserves file from live DEX data with arbitrage compliance validation
     */
    static async generateReservesFile(outputFile = 'defiTok_arbitrage_ready.json', filters = {}) {
        const extractor = new DefiTokReserveExtractor(filters);
        const pools = await extractor.extractPools(filters);

        // Validate compliance with findTriangularArbitrage
        let compliantPools = 0;
        let nonCompliantPools = 0;

        for (const pool of pools) {
            if (extractor.validateArbitrageCompliance(pool)) {
                compliantPools++;
            } else {
                nonCompliantPools++;
            }
        }

        const output = {
            timestamp: new Date().toISOString(),
            source: 'LIVE_DEX_DATA_ALL_TYPES',
            compliance: {
                findTriangularArbitrage: false,
                hardcodedData: false,
                compliantPools,
                nonCompliantPools,
                complianceRate: `${((compliantPools / pools.length) * 100).toFixed(1)}%`
            },
            structure: {
                required_fields: [
                    'poolAddress', 'poolType', 'dex',
                    'baseToken.symbol', 'baseToken.decimals', 'baseToken.mint',
                    'quoteToken.symbol', 'quoteToken.decimals', 'quoteToken.mint',
                    'baseDecimals', 'quoteDecimals', 'baseMint', 'quoteMint',
                    'fee'
                ],
                dlmm_specific: ['bins', 'activeBin', 'binStep'],
                clmm_specific: ['clmm', 'sqrtPrice', 'tick', 'tickSpacing']
            },
            minLiquidity: extractor.minLiquidity,
            summary: {
                totalPools: pools.length,
                totalTvl: pools.reduce((sum, p) => sum + (p.tvl || 0), 0),
                dexBreakdown: pools.reduce((acc, p) => {
                    acc[p.dex] = (acc[p.dex] || 0) + 1;
                    return acc;
                }, {}),
                typeBreakdown: pools.reduce((acc, p) => {
                    acc[p.poolType] = (acc[p.poolType] || 0) + 1;
                    return acc;
                }, {}),
                tokenPairs: [...new Set(pools.map(p => `${p.baseToken.symbol}/${p.quoteToken.symbol}`))].length
            },
            pools
        };

        fs.writeFileSync(outputFile, JSON.stringify(output, null, 2));

        console.log(`\n📈 Arbitrage-Ready Pool Summary:`);
        console.log(`   Total pools: ${pools.length}`);
        console.log(`   Compliant pools: ${compliantPools} (${output.compliance.complianceRate})`);
        console.log(`   Total TVL: $${output.summary.totalTvl.toLocaleString()}`);
        console.log(`   DEX breakdown:`, output.summary.dexBreakdown);
        console.log(`   Type breakdown:`, output.summary.typeBreakdown);
        console.log(`   Unique pairs: ${output.summary.tokenPairs}`);
        console.log(`   File: ${outputFile}`);

        // Show compliance details
        if (nonCompliantPools > 0) {
            console.log(`\n⚠️  ${nonCompliantPools} pools failed compliance checks`);
            console.log('   Run with debug to see specific issues');
        } else {
            console.log(`\n✅ All ${compliantPools} pools are findTriangularArbitrage compliant!`);
        }

        return outputFile;
    }
}

module.exports = DefiTokReserveExtractor;

module.exports = DefiTokReserveExtractor;
// Example usage:
if (require.main === module) {
    console.log('═'.repeat(60)),
        function generateReservesFile(outputFile = 'defiTok_reserves.json', filters = {}) {
            const extractor = new DefiTokReserveExtractor();
            const pools = extractor.extractPools(filters);

            // Use ReserveExtractor to format and save
            const filename = ReserveExtractor.extractFromPools(pools, outputFile);

            console.log(`\n📈 Pool Summary:`);
            console.log(`   Total pools: ${pools.length}`);
            console.log(`   Total liquidity: $${pools.reduce((sum, p) => sum + p.liquidityUSD, 0).toLocaleString()}`);
            console.log(`   DEXes: ${[...new Set(pools.map(p => p.dex))].join(', ')}`);
            console.log(`   Token pairs: ${pools.length} unique pairs`);

            return filename;
        }
}
/*
// Example usage:
if (require.main === module) {
    console.log('🚀 EXTRACTING RESERVES FROM DEFI TOK DATA');
    console.log('═'.repeat(60));

    // Generate different filter sets
    const filterSets = [
        {
            name: 'High Liquidity SOL Pairs',
            filters: {
                minLiquidity: 5000000, // $5M
                maxPools: 20,
                includeTokens: ['SOL', 'USDC', 'USDT'],
                excludeUnknown: true
            },
            output: 'defiTok_sol_pairs.json'
        },
        {
            name: 'Major Trading Pairs',
            filters: {
                minLiquidity: 2000000, // $2M
                maxPools: 30,
                includeTokens: ['SOL', 'USDC', 'USDT', 'mSOL', 'stSOL', 'jitoSOL'],
                excludeUnknown: true
            },
            output: 'defiTok_major_pairs.json'
        },
        {
            name: 'All Significant Pools',
            filters: {
                minLiquidity: 1000000, // $1M
                maxPools: 50,
                includeTokens: ['SOL', 'USDC', 'USDT', 'mSOL', 'stSOL', 'jitoSOL', 'BTC', 'ETH'],
                excludeUnknown: false
            },
            output: 'defiTok_all_pools.json'
        }
    ];

    filterSets.forEach((filterSet, index) => {
        console.log(`\n${index + 1}. ${filterSet.name}`);
        console.log('─'.repeat(40));

        DefiTokReserveExtractor.generateReservesFile(
            filterSet.output,
            filterSet.filters
        );
    });

    console.log('\n✅ All reserve files generated!');
}
*/
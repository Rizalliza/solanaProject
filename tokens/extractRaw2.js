/**
 * EXTRACT RESERVES FROM DEFI TOK TOKENS
 * 
 * Maps defiTok.js token data to reserveExtractor.js format
 * Generates realistic reserve amounts based on liquidity data
 */

const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');
const { TOKEN_DECIMALS, getTokenDecimals } = require('./defiTok.js');
const ReserveExtractor = require('./reserveExtractor.js');
const PoolAddressRegistry = require('../utils/PoolAddressRegistry.js');

Decimal.set({ precision: 60, rounding: Decimal.ROUND_FLOOR });

class DefiTokReserveExtractor {
    constructor() {
        this.pools = [];
        this.tokenDecimals = this.buildTokenDecimalsMap();
    }

    /**
     * Build a clean token decimals map from defiTok.js
     */
    buildTokenDecimalsMap() {
        const decimalsMap = {};

        // Process the bottom section with decimals
        const tokenEntries = Object.entries(TOKEN_DECIMALS);

        for (const [key, value] of tokenEntries) {
            // Skip numbered entries (pool data), focus on token mint entries
            if (key.length > 30) { // Token mints are long addresses
                if (value.decimals && value.symbol) {
                    // Handle nested decimals structure
                    const decimals = typeof value.decimals === 'object' ?
                        value.decimals.decimals : value.decimals;

                    decimalsMap[key] = {
                        decimals: decimals,
                        symbol: value.symbol
                    };
                }
            }
        }

        console.log(`📊 Built decimals map for ${Object.keys(decimalsMap).length} tokens`);
        return decimalsMap;
    }

    /**
     * Get token info with fallback
     */
    getTokenInfo(mint) {
        const tokenInfo = this.tokenDecimals[mint];
        if (tokenInfo) {
            return tokenInfo;
        }

        // Common fallbacks
        const commonTokens = {
            'So11111111111111111111111111111111111111112': { decimals: 9, symbol: 'SOL' },
            'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { decimals: 6, symbol: 'USDC' },
            'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': { decimals: 6, symbol: 'USDT' }
        };

        return commonTokens[mint] || { decimals: 9, symbol: 'UNKNOWN' };
    }

    /**
     * Generate realistic reserves based on liquidity
     */
    generateReserves(pool, liquidityUSD) {
        const baseTokenInfo = this.getTokenInfo(pool.baseToken);
        const quoteTokenInfo = this.getTokenInfo(pool.quoteToken);

        // Estimate price ratio (simple heuristic)
        let basePrice = 1; // Default
        let quotePrice = 1;

        // Common price estimates (rough)
        if (baseTokenInfo.symbol === 'SOL') basePrice;
        else if (baseTokenInfo.symbol === 'USDC') basePrice = 1;
        else if (baseTokenInfo.symbol === 'USDT') basePrice = 1;


        if (quoteTokenInfo.symbol === 'SOL') quotePrice;
        else if (quoteTokenInfo.symbol === 'USDC') quotePrice = 1;
        else if (quoteTokenInfo.symbol === 'USDT') quotePrice = 1;

        // Split liquidity 50/50 between tokens
        const baseValueUSD = liquidityUSD / 2;
        const quoteValueUSD = liquidityUSD / 2;

        // Calculate token amounts
        const baseTokenAmount = baseValueUSD / basePrice;
        const quoteTokenAmount = quoteValueUSD / quotePrice;

        // Convert to raw amounts (with decimals)
        const baseReserve = new Decimal(baseTokenAmount)
            .mul(Math.pow(10, baseTokenInfo.decimals))
            .floor()
            .toString();

        const quoteReserve = new Decimal(quoteTokenAmount)
            .mul(Math.pow(10, quoteTokenInfo.decimals))
            .floor()
            .toString();

        return {
            baseReserve,
            quoteReserve,
            baseTokenInfo,
            quoteTokenInfo
        };
    }

    /**
     * Convert defiTok pool to reserveExtractor format
     */
    convertPool(poolData) {
        const reserves = this.generateReserves(poolData, poolData.liquidityUSD);

        return {
            poolAddress: poolData.address,
            dex: poolData.dex || 'unknown',
            type: poolData.poolType || 'cpmm',
            xReserve: reserves.baseReserve,
            yReserve: reserves.quoteReserve,
            feePct: poolData.fee?.toString() || '0.003',
            tokenMintA: poolData.baseToken,
            tokenMintB: poolData.quoteToken,
            tokenASymbol: reserves.baseTokenInfo.symbol,
            tokenBSymbol: reserves.quoteTokenInfo.symbol,
            tokenADecimals: reserves.baseTokenInfo.decimals,
            tokenBDecimals: reserves.quoteTokenInfo.decimals,
            liquidityUSD: poolData.liquidityUSD,
            volume24h: poolData.volume24h
        };
    }

    /**
     * Extract pools from defiTok data
     */
    extractPools(filters = {}) {
        const {
            minLiquidity = 1000000, // $1M minimum
            maxPools = 50,
            includeTokens = ['SOL', 'USDC', 'USDT'],
            excludeUnknown = true
        } = filters;

        console.log('🔍 Extracting pools from defiTok data...');
        console.log(`   Min liquidity: $${minLiquidity.toLocaleString()}`);
        console.log(`   Max pools: ${maxPools}`);
        console.log(`   Include tokens: ${includeTokens.join(', ')}`);

        const pools = [];
        const tokenEntries = Object.entries(TOKEN_DECIMALS);

        for (const [key, poolData] of tokenEntries) {
            // Only process numbered entries (pool data)
            if (!isNaN(key) && poolData.liquidityUSD >= minLiquidity) {
                const baseTokenInfo = this.getTokenInfo(poolData.baseToken);
                const quoteTokenInfo = this.getTokenInfo(poolData.quoteToken);

                // Filter by included tokens
                const hasIncludedToken =
                    includeTokens.includes(baseTokenInfo.symbol) ||
                    includeTokens.includes(quoteTokenInfo.symbol);

                // Skip unknown tokens if requested
                const hasUnknown =
                    baseTokenInfo.symbol === 'UNKNOWN' ||
                    quoteTokenInfo.symbol === 'UNKNOWN';

                if (hasIncludedToken && !(excludeUnknown && hasUnknown)) {
                    const convertedPool = this.convertPool(poolData);
                    pools.push(convertedPool);

                    if (pools.length >= maxPools) break;
                }
            }
        }

        console.log(`✅ Extracted ${pools.length} pools`);
        return pools;
    }

    /**
     * Generate reserves file from defiTok data
     */
    static generateReservesFile(outputFile = 'defiTok_reserves.json', filters = {}) {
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

    /**
     * Extract Raydium pool addresses using PoolAddressRegistry
     */
    async extractRaydiumPoolAddresses(poolsJsonPath, minLiquidity = 800000) {
        console.log('🔍 Extracting Raydium pool addresses...');
        console.log(`   Min liquidity: $${minLiquidity.toLocaleString()}`);

        try {
            const registry = new PoolAddressRegistry();

            // Load pools from JSON file (your existing pool data)
            await registry.loadFromJSON(poolsJsonPath);

            // Get all Raydium pools
            const allRaydiumPools = registry.getPoolsByDex('raydium');
            console.log(`Found ${allRaydiumPools.length} Raydium pools total`);

            // Filter by liquidity (check tvl, liquidity, or liquidityUSD fields)
            const raydiumPools = allRaydiumPools.filter(pool => {
                // Check multiple possible liquidity field structures
                const liquidity = pool.tvl ||
                    pool.liquidity?.tvl ||
                    pool.liquidity ||
                    pool.liquidityUSD ||
                    pool.raw?.tvl ||
                    pool.raw?.liquidity ||
                    0;

                const liquidityValue = parseFloat(liquidity);

                // Debug logging for first few pools
                if (allRaydiumPools.indexOf(pool) < 3) {
                    console.log(`   Debug pool ${pool.id}: liquidity=${liquidity}, parsed=${liquidityValue}`);
                }

                return liquidityValue >= minLiquidity;
            });

            console.log(`After liquidity filter (>$${minLiquidity.toLocaleString()}): ${raydiumPools.length} pools`);

            // Filter by pool type
            const raydiumCLMM = raydiumPools.filter(pool => pool.poolType === 'clmm');
            const raydiumCPMM = raydiumPools.filter(pool => pool.poolType === 'cpmm');

            console.log(`  - CLMM pools: ${raydiumCLMM.length}`);
            console.log(`  - CPMM pools: ${raydiumCPMM.length}`);

            // Return organized results
            return {
                all: raydiumPools,
                clmm: raydiumCLMM,
                cpmm: raydiumCPMM,
                addresses: {
                    all: raydiumPools.map(p => p.poolAddress),
                    clmm: raydiumCLMM.map(p => p.poolAddress),
                    cpmm: raydiumCPMM.map(p => p.poolAddress)
                }
            };

        } catch (error) {
            console.error('❌ Error extracting Raydium pools:', error.message);
            throw error;
        }
    }

    /**
     * Get Raydium pools with specific token pairs
     */
    async extractRaydiumPoolsForPairs(poolsJsonPath, pairs = ['SOL/USDC', 'SOL/USDT'], minLiquidity = 800000) {
        console.log(`🎯 Extracting Raydium pools for pairs: ${pairs.join(', ')}`);
        console.log(`   Min liquidity: $${minLiquidity.toLocaleString()}`);

        try {
            const registry = new PoolAddressRegistry();
            await registry.loadFromJSON(poolsJsonPath);

            const results = {};

            for (const pair of pairs) {
                // Get all pools for this pair
                const allPools = registry.getPoolsForPair(pair);

                // Filter for Raydium only and liquidity requirement
                const raydiumPools = allPools.filter(pool => {
                    const isRaydium = pool.dex === 'raydium';

                    // Check multiple possible liquidity field structures
                    const liquidity = pool.tvl ||
                        pool.liquidity?.tvl ||
                        pool.liquidity ||
                        pool.liquidityUSD ||
                        pool.raw?.tvl ||
                        pool.raw?.liquidity ||
                        0;

                    const liquidityValue = parseFloat(liquidity);
                    const hasEnoughLiquidity = liquidityValue >= minLiquidity;

                    // Debug logging for first few Raydium pools
                    if (isRaydium && allPools.filter(p => p.dex === 'raydium').indexOf(pool) < 2) {
                        console.log(`   Debug ${pair} pool ${pool.id}: liquidity=${liquidity}, parsed=${liquidityValue}`);
                    }

                    return isRaydium && hasEnoughLiquidity;
                });

                results[pair] = {
                    all: raydiumPools,
                    clmm: raydiumPools.filter(p => p.poolType === 'clmm'),
                    cpmm: raydiumPools.filter(p => p.poolType === 'cpmm'),
                    addresses: raydiumPools.map(p => p.poolAddress)
                };

                console.log(`  ${pair}: ${raydiumPools.length} Raydium pools (${results[pair].clmm.length} CLMM, ${results[pair].cpmm.length} CPMM)`);
            }

            return results;

        } catch (error) {
            console.error('❌ Error extracting Raydium pools for pairs:', error.message);
            throw error;
        }
    }

    /**
     * Static method to easily extract Raydium pool addresses
     */
    static async extractRaydiumAddresses(poolsJsonPath = './output/FINAL_reserves_pool_array.json', minLiquidity = 800000) {
        const extractor = new DefiTokReserveExtractor();
        return await extractor.extractRaydiumPoolAddresses(poolsJsonPath, minLiquidity);
    }

    /**
     * Static method to extract Raydium pools for specific pairs
     */
    static async extractRaydiumForPairs(poolsJsonPath = './output/FINAL_reserves_pool_array.json', pairs = ['SOL/USDC', 'SOL/USDT'], minLiquidity = 800000) {
        const extractor = new DefiTokReserveExtractor();
        return await extractor.extractRaydiumPoolsForPairs(poolsJsonPath, pairs, minLiquidity);
    }

    /**
     * Direct extraction method - bypasses PoolAddressRegistry completely
     */
    static async extractRaydiumDirect(poolsJsonPath = './output/FINAL_reserves_pool_array.json', minLiquidity = 800000) {
        console.log('🔍 DIRECT EXTRACTION: Raydium pools...');
        console.log(`   File: ${poolsJsonPath}`);
        console.log(`   Min liquidity threshold: $${minLiquidity.toLocaleString()}`);

        try {
            // Read JSON directly
            const raw = fs.readFileSync(poolsJsonPath, 'utf8');
            const allPools = JSON.parse(raw);

            // Filter for Raydium pools
            const raydiumPools = allPools.filter(pool =>
                pool.dex && pool.dex.toLowerCase() === 'raydium'
            );

            console.log(`📊 Found ${raydiumPools.length} Raydium pools total`);

            // Apply liquidity filter using raw.liquidity field
            const filteredPools = raydiumPools.filter(pool => {
                const rawLiquidity = parseFloat(pool.raw?.liquidity || 0);

                // Convert atomic units to approximate USD
                // This is rough - you'd need exact pricing for accuracy
                const estimatedUSD = rawLiquidity > 1000000000000 ? rawLiquidity / 1000000 : 0;

                return estimatedUSD >= minLiquidity;
            });

            console.log(`💰 After liquidity filter: ${filteredPools.length} pools`);

            // Organize by type and extract addresses
            const clmmPools = filteredPools.filter(p => p.poolType?.toLowerCase() === 'clmm');
            const cpmmPools = filteredPools.filter(p => p.poolType?.toLowerCase() === 'cpmm');

            console.log(`   - CLMM pools: ${clmmPools.length}`);
            console.log(`   - CPMM pools: ${cpmmPools.length}`);

            // Show sample pools found
            console.log('\n✅ Sample pools:');
            filteredPools.slice(0, 3).forEach(pool => {
                const pair = `${pool.baseToken?.symbol}/${pool.quoteToken?.symbol}`;
                console.log(`   ${pool.id}: ${pair} (${pool.poolType})`);
            });

            return {
                all: filteredPools,
                clmm: clmmPools,
                cpmm: cpmmPools,
                addresses: {
                    all: filteredPools.map(p => p.id),
                    clmm: clmmPools.map(p => p.id),
                    cpmm: cpmmPools.map(p => p.id)
                },
                details: filteredPools.map(pool => ({
                    id: pool.id,
                    type: pool.poolType?.toLowerCase(),
                    pair: `${pool.baseToken?.symbol}/${pool.quoteToken?.symbol}`,
                    baseMint: pool.baseToken?.mint,
                    quoteMint: pool.quoteToken?.mint,
                    baseDecimals: pool.baseToken?.decimals,
                    quoteDecimals: pool.quoteToken?.decimals,
                    rawLiquidity: pool.raw?.liquidity,
                    xReserve: pool.raw?.reserve_x_amount,
                    yReserve: pool.raw?.reserve_y_amount,
                    fee: pool.fee
                }))
            };

        } catch (error) {
            console.error('❌ Error in direct extraction:', error.message);
            throw error;
        }
    }

    /**
     * Extract specific pairs directly
     */
    static async extractRaydiumPairsDirect(poolsJsonPath = './output/FINAL_reserves_pool_array.json', pairs = ['SOL/USDC', 'SOL/USDT']) {
        console.log(`🎯 DIRECT PAIR EXTRACTION: ${pairs.join(', ')}`);

        try {
            // Read JSON directly
            const raw = fs.readFileSync(poolsJsonPath, 'utf8');
            const allPools = JSON.parse(raw);

            // Filter for Raydium pools
            const raydiumPools = allPools.filter(pool =>
                pool.dex && pool.dex.toLowerCase() === 'raydium'
            );

            const results = {};

            for (const targetPair of pairs) {
                // Find pools matching this pair
                const pairPools = raydiumPools.filter(pool => {
                    const poolPair = `${pool.baseToken?.symbol}/${pool.quoteToken?.symbol}`;
                    return poolPair === targetPair;
                });

                results[targetPair] = {
                    pools: pairPools,
                    addresses: pairPools.map(p => p.id),
                    clmm: pairPools.filter(p => p.poolType?.toLowerCase() === 'clmm'),
                    cpmm: pairPools.filter(p => p.poolType?.toLowerCase() === 'cpmm'),
                    count: pairPools.length
                };

                console.log(`   ${targetPair}: ${pairPools.length} pools found`);
                pairPools.forEach(pool => {
                    console.log(`     - ${pool.id} (${pool.poolType})`);
                });
            }

            return results;

        } catch (error) {
            console.error('❌ Error in direct pair extraction:', error.message);
            throw error;
        }
    }

    /**
     * Debug method - Extract all Raydium pools regardless of liquidity
     */
    async extractAllRaydiumPools(poolsJsonPath) {
        console.log('🔍 Extracting ALL Raydium pools (no liquidity filter)...');

        try {
            // Read JSON directly instead of using PoolAddressRegistry to debug field mapping
            const fs = require('fs');
            const raw = fs.readFileSync(poolsJsonPath, 'utf8');
            const allPools = JSON.parse(raw);

            // Filter for Raydium pools
            const raydiumPools = allPools.filter(pool =>
                pool.dex && pool.dex.toLowerCase() === 'raydium'
            );

            console.log(`Found ${raydiumPools.length} Raydium pools total`);

            // Show detailed info for debugging
            console.log('\n🔍 Detailed Pool Info:');
            raydiumPools.forEach((pool, index) => {
                if (index < 5) { // Show first 5 pools
                    const poolId = pool.id || pool.address || pool.poolAddress || 'NO_ID';
                    const rawLiquidity = pool.raw?.liquidity || 'NO_RAW_LIQUIDITY';
                    const topLevelLiquidity = pool.liquidity?.tvl || pool.liquidity || 'NO_TOP_LIQUIDITY';
                    const poolType = pool.poolType || 'NO_TYPE';

                    console.log(`   Pool ${index + 1}:`);
                    console.log(`     ID: ${poolId}`);
                    console.log(`     Type: ${poolType}`);
                    console.log(`     Raw liquidity: ${rawLiquidity}`);
                    console.log(`     Top-level liquidity: ${topLevelLiquidity}`);
                    console.log(`     Pair: ${pool.baseToken?.symbol}/${pool.quoteToken?.symbol}`);
                }
            });

            const raydiumCLMM = raydiumPools.filter(pool =>
                pool.poolType && pool.poolType.toLowerCase() === 'clmm'
            );
            const raydiumCPMM = raydiumPools.filter(pool =>
                pool.poolType && pool.poolType.toLowerCase() === 'cpmm'
            );

            console.log(`\n📊 All Raydium Pools (no filter):`);
            console.log(`  - Total: ${raydiumPools.length}`);
            console.log(`  - CLMM pools: ${raydiumCLMM.length}`);
            console.log(`  - CPMM pools: ${raydiumCPMM.length}`);

            // Return with corrected field mapping
            const correctedPools = raydiumPools.map(pool => ({
                poolAddress: pool.id || pool.address || pool.poolAddress,
                id: pool.id || pool.address || pool.poolAddress,
                poolType: pool.poolType?.toLowerCase() || 'unknown',
                dex: pool.dex,
                baseToken: pool.baseToken,
                quoteToken: pool.quoteToken,
                baseSymbol: pool.baseToken?.symbol,
                quoteSymbol: pool.quoteToken?.symbol,
                liquidity: pool.raw?.liquidity || pool.liquidity?.tvl || 0,
                tvl: pool.raw?.liquidity || pool.liquidity?.tvl || 0,
                fee: pool.fee,
                _original: pool
            }));

            return {
                all: correctedPools,
                clmm: correctedPools.filter(p => p.poolType === 'clmm'),
                cpmm: correctedPools.filter(p => p.poolType === 'cpmm'),
                addresses: {
                    all: correctedPools.map(p => p.poolAddress),
                    clmm: correctedPools.filter(p => p.poolType === 'clmm').map(p => p.poolAddress),
                    cpmm: correctedPools.filter(p => p.poolType === 'cpmm').map(p => p.poolAddress)
                }
            };

        } catch (error) {
            console.error('❌ Error extracting all Raydium pools:', error.message);
            throw error;
        }
    }

    /**
     * Extract Raydium pools with corrected field mapping
     */
    async extractRaydiumPoolsFixed(poolsJsonPath, minLiquidity = 800000) {
        console.log('🔍 Extracting Raydium pools (FIXED field mapping)...');
        console.log(`   Min liquidity: $${minLiquidity.toLocaleString()}`);

        try {
            // Read JSON directly for better control
            const fs = require('fs');
            const raw = fs.readFileSync(poolsJsonPath, 'utf8');
            const allPools = JSON.parse(raw);

            // Filter for Raydium pools
            const raydiumPoolsRaw = allPools.filter(pool =>
                pool.dex && pool.dex.toLowerCase() === 'raydium'
            );

            console.log(`Found ${raydiumPoolsRaw.length} Raydium pools total`);

            // Apply liquidity filter with correct field mapping
            const raydiumPools = raydiumPoolsRaw.filter(pool => {
                // The real liquidity is in raw.liquidity (atomic units)
                const rawLiquidity = parseFloat(pool.raw?.liquidity || 0);

                // Convert from atomic units to rough USD estimate
                // Assuming it's mostly SOL/USDC pairs, rough conversion
                const estimatedUSD = rawLiquidity / 1000000; // Very rough estimate

                return estimatedUSD >= minLiquidity;
            });

            console.log(`After liquidity filter (>$${minLiquidity.toLocaleString()}): ${raydiumPools.length} pools`);

            // Correct field mapping
            const correctedPools = raydiumPools.map(pool => ({
                poolAddress: pool.id || pool.address,
                id: pool.id,
                poolType: pool.poolType?.toLowerCase(),
                dex: pool.dex,
                baseToken: pool.baseToken,
                quoteToken: pool.quoteToken,
                baseSymbol: pool.baseToken?.symbol,
                quoteSymbol: pool.quoteToken?.symbol,
                baseMint: pool.baseToken?.mint,
                quoteMint: pool.quoteToken?.mint,
                baseDecimals: pool.baseToken?.decimals || pool.baseDecimals,
                quoteDecimals: pool.quoteToken?.decimals || pool.quoteDecimals,
                xReserve: pool.raw?.reserve_x_amount,
                yReserve: pool.raw?.reserve_y_amount,
                liquidity: pool.raw?.liquidity,
                fee: pool.fee,
                pair: `${pool.baseToken?.symbol}/${pool.quoteToken?.symbol}`,
                _original: pool
            }));

            const clmmPools = correctedPools.filter(p => p.poolType === 'clmm');
            const cpmmPools = correctedPools.filter(p => p.poolType === 'cpmm');

            console.log(`  - CLMM pools: ${clmmPools.length}`);
            console.log(`  - CPMM pools: ${cpmmPools.length}`);

            // Show first few pools for verification
            console.log('\n✅ Sample pools found:');
            correctedPools.slice(0, 3).forEach(pool => {
                console.log(`   ${pool.id}: ${pool.pair} (${pool.poolType})`);
            });

            return {
                all: correctedPools,
                clmm: clmmPools,
                cpmm: cpmmPools,
                addresses: {
                    all: correctedPools.map(p => p.poolAddress),
                    clmm: clmmPools.map(p => p.poolAddress),
                    cpmm: cpmmPools.map(p => p.poolAddress)
                }
            };

        } catch (error) {
            console.error('❌ Error extracting Raydium pools (fixed):', error.message);
            throw error;
        }
    }
}

module.exports = DefiTokReserveExtractor;

// Example usage:
if (require.main === module) {
    console.log('🚀 EXTRACTING RESERVES FROM DEFI TOK DATA');
    console.log('═'.repeat(60));

    // Generate different filter sets
    const filterSets = [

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

    // NEW: Extract Raydium pool addresses - wrapped in async function
    async function extractRaydiumAddresses() {
        console.log('\n🔍 EXTRACTING RAYDIUM POOL ADDRESSES');
        console.log('═'.repeat(60));

        try {
            // First, debug all Raydium pools
            console.log('\n🔍 DEBUG: Checking all Raydium pools...');
            const extractor = new DefiTokReserveExtractor();
            const allRaydiumDebug = await extractor.extractAllRaydiumPools('./output/FINAL_reserves_pool_array.json');

            // Try the fixed extraction method
            console.log('\n🚀 USING FIXED EXTRACTION METHOD...');
            const raydiumPoolsFixed = await extractor.extractRaydiumPoolsFixed('./output/FINAL_reserves_pool_array.json', 1000); // Lower threshold for testing

            console.log('\n📊 Fixed Raydium Pool Summary:');
            console.log(`   Total Raydium pools: ${raydiumPoolsFixed.all.length}`);
            console.log(`   CLMM pools: ${raydiumPoolsFixed.clmm.length}`);
            console.log(`   CPMM pools: ${raydiumPoolsFixed.cpmm.length}`);

            // Save the fixed results
            if (raydiumPoolsFixed.all.length > 0) {
                fs.writeFileSync('./output/raydium_all_addresses_FIXED.json',
                    JSON.stringify(raydiumPoolsFixed.addresses.all, null, 2));
                fs.writeFileSync('./output/raydium_clmm_addresses_FIXED.json',
                    JSON.stringify(raydiumPoolsFixed.addresses.clmm, null, 2));
                fs.writeFileSync('./output/raydium_cpmm_addresses_FIXED.json',
                    JSON.stringify(raydiumPoolsFixed.addresses.cpmm, null, 2));

                console.log('\n💾 Saved FIXED address files:');
                console.log('   - ./output/raydium_all_addresses_FIXED.json');
                console.log('   - ./output/raydium_clmm_addresses_FIXED.json');
                console.log('   - ./output/raydium_cpmm_addresses_FIXED.json');
            }

            // Extract all Raydium pools with original method (for comparison)
            console.log('\n⚙️  Testing original method for comparison...');
            const raydiumPools = await DefiTokReserveExtractor.extractRaydiumAddresses();

            console.log('\n📊 Raydium Pool Summary:');
            console.log(`   Total Raydium pools: ${raydiumPools.all.length}`);
            console.log(`   CLMM pools: ${raydiumPools.clmm.length}`);
            console.log(`   CPMM pools: ${raydiumPools.cpmm.length}`);

            // Save addresses to files
            fs.writeFileSync('./output/raydium_all_addresses.json',
                JSON.stringify(raydiumPools.addresses.all, null, 2));
            fs.writeFileSync('./output/raydium_clmm_addresses.json',
                JSON.stringify(raydiumPools.addresses.clmm, null, 2));
            fs.writeFileSync('./output/raydium_cpmm_addresses.json',
                JSON.stringify(raydiumPools.addresses.cpmm, null, 2));

            console.log('\n💾 Saved address files:');
            console.log('   - ./output/raydium_all_addresses.json');
            console.log('   - ./output/raydium_clmm_addresses.json');
            console.log('   - ./output/raydium_cpmm_addresses.json');

            // Extract for specific pairs
            console.log('\n🎯 Extracting for specific pairs...');
            const pairPools = await DefiTokReserveExtractor.extractRaydiumForPairs();

            console.log('\n📈 Pair-specific Results:');
            for (const [pair, data] of Object.entries(pairPools)) {
                console.log(`   ${pair}: ${data.all.length} pools (${data.clmm.length} CLMM, ${data.cpmm.length} CPMM)`);

                // Save pair-specific addresses
                fs.writeFileSync(`./output/raydium_${pair.replace('/', '_')}_addresses.json`,
                    JSON.stringify(data.addresses, null, 2));
            }

            // NEW: Direct extraction method - bypasses PoolAddressRegistry completely
            console.log('\n🚀 TRYING DIRECT EXTRACTION (no PoolAddressRegistry)...');
            const raydiumDirect = await DefiTokReserveExtractor.extractRaydiumDirect('./output/FINAL_reserves_pool_array.json', 1000);

            console.log('\n📊 Direct Extraction Results:');
            console.log(`   Total pools: ${raydiumDirect.all.length}`);
            console.log(`   CLMM pools: ${raydiumDirect.clmm.length}`);
            console.log(`   CPMM pools: ${raydiumDirect.cpmm.length}`);

            // Test specific pair extraction
            console.log('\n🎯 Testing specific pair extraction...');
            const pairResults = await DefiTokReserveExtractor.extractRaydiumPairsDirect('./output/FINAL_reserves_pool_array.json', ['SOL/USDC', 'SOL/USDT']);

            // Save direct extraction results
            if (raydiumDirect.all.length > 0) {
                fs.writeFileSync('./output/raydium_DIRECT_all_addresses.json',
                    JSON.stringify(raydiumDirect.addresses.all, null, 2));
                fs.writeFileSync('./output/raydium_DIRECT_details.json',
                    JSON.stringify(raydiumDirect.details, null, 2));

                console.log('\n💾 Saved DIRECT extraction files:');
                console.log('   - ./output/raydium_DIRECT_all_addresses.json');
                console.log('   - ./output/raydium_DIRECT_details.json');
            }

            // First, debug all Raydium pools
            console.log('\n🔍 DEBUG: Checking all Raydium pools...');


            // Call the async function
            extractRaydiumAddresses();
        } catch (error) {
            console.error('❌ Error during Raydium extraction:', error.message);
        }
    }
}

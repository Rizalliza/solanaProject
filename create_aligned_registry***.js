// ============================================================================
// CREATE ALIGNED REGISTRY STRUCTURE
// ============================================================================
// This script creates exactly what PoolManager.js + PoolAddressRegistry.js need
// Based on your current comprehensive registry data
// ============================================================================

const fs = require('fs');
const PoolManager = require('./utils/PoolManager.js');
const PoolAddressRegistry = require('./utils/PoolAddressRegistry.js');

console.log('🔧 Creating aligned registry structure for PoolManager + PoolAddressRegistry...\n');

// ============================================================================
// STEP 1: Load and Validate with PoolManager
// ============================================================================

console.log('📖 Step 1: Loading comprehensive registry...');
const comprehensive = JSON.parse(fs.readFileSync('./output/pool_registry_comprehensive***.json', 'utf8'));
console.log(`   Loaded: ${comprehensive.length} pools\n`);

console.log('🔍 Step 2: Processing with PoolManager (normalize + validate)...');
const poolManager = new PoolManager({
    strict: false,      // Allow pools with warnings
    logLevel: 'error'   // Only show errors
});

const processedResult = poolManager.processPools(comprehensive);
const validPools = processedResult.valid;
const invalidPools = processedResult.invalid;

console.log(`   ✅ Valid: ${validPools.length} pools`);
console.log(`   ❌ Invalid: ${invalidPools.length} pools`);
if (invalidPools.length > 0) {
    console.log(`   📋 First error: ${invalidPools[0]?.errors?.[0] || 'Unknown'}`);
}
console.log('');

// ============================================================================
// STEP 2: Create PoolAddressRegistry Compatible Structure
// ============================================================================

console.log('🏗️  Step 3: Creating PoolAddressRegistry structure...');
const registry = new PoolAddressRegistry({
    cachePath: './pool_registry_cache.json'
});

// Add all valid pools to registry
let addedCount = 0;
for (const pool of validPools) {
    try {
        // Convert poolManager format to registry static data format
        const staticData = {
            // Required fields (from PoolManager normalization)
            poolAddress: pool.poolAddress,
            poolType: pool.poolType.toLowerCase(),
            dex: pool.dex.toLowerCase(),

            // Token info (normalized by PoolManager)
            baseMint: pool.baseMint,
            quoteMint: pool.quoteMint,
            baseSymbol: pool.baseToken.symbol,
            quoteSymbol: pool.quoteToken.symbol,
            baseDecimals: pool.baseDecimals,
            quoteDecimals: pool.quoteDecimals,

            // Fee (normalized by PoolManager)
            fee: pool.fee || 0,

            // Type-specific static data
            tickSpacing: pool.tickSpacing,
            binStep: pool.binStep,

            // Program IDs (from registry defaults)
            programId: pool.programId || {
                raydium: {
                    ammV4: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
                    clmm: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
                    cpmm: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C'
                },
                orca: {
                    whirlpool: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc'
                },
                meteora: {
                    dlmm: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo'
                }
            },

            // Metadata
            addedAt: Date.now(),
            pair: `${pool.baseToken.symbol}/${pool.quoteToken.symbol}`,
        };

        registry.addPool(staticData);
        addedCount++;
    } catch (e) {
        console.log(`   ⚠️ Failed to add pool ${pool.poolAddress}: ${e.message}`);
    }
}

console.log(`   ✅ Added: ${addedCount} pools to registry\n`);

// ============================================================================
// STEP 3: Create the 3 Essential Files
// ============================================================================

console.log('📦 Step 4: Creating 3 essential files...\n');

// FILE 1: Minimal extraction map (poolAddress + dex + type only)
const extractionMap = validPools.map(pool => ({
    poolAddress: pool.poolAddress,
    dex: pool.dex,
    poolType: pool.poolType
}));

fs.writeFileSync('./output/pool_extraction_map***.json', JSON.stringify({
    version: '1.0',
    description: 'Minimal data for reserve extraction - aligned with EnhancedBatchReserveFetcher',
    usage: 'Use with fetchPoolReserves(poolAddress, poolType, dex)',
    totalPools: extractionMap.length,
    extractionMap
}, null, 2));

console.log('✅ 1. pool_extraction_map***.json');
console.log(`   📊 ${extractionMap.length} pools with [poolAddress, dex, poolType]`);
console.log(`   💡 Use: enricher.fetchPoolReserves(pool.poolAddress, pool.poolType, pool.dex)\n`);

// FILE 2: PoolAddressRegistry cache format
registry.saveToCache();
console.log('✅ 2. pool_registry_cache.json (PoolAddressRegistry format)');
console.log(`   📊 ${registry.getStats().totalPools} pools cached`);
console.log(`   💡 Use: registry.loadFromCache(); registry.getPool(address)\n`);

// FILE 3: Complete pools for bot (PoolManager normalized)
const botData = {
    version: '1.0',
    description: 'PoolManager-normalized pools ready for bot operation',
    usage: 'Pre-validated pools that can be directly enriched with reserves',
    stats: {
        totalPools: validPools.length,
        byDex: {},
        byType: {}
    },
    pools: validPools
};

// Calculate stats
validPools.forEach(pool => {
    const dex = pool.dex;
    const type = pool.poolType;
    botData.stats.byDex[dex] = (botData.stats.byDex[dex] || 0) + 1;
    botData.stats.byType[type] = (botData.stats.byType[type] || 0) + 1;
});

fs.writeFileSync('./output/bot_ready_pools***.json', JSON.stringify(botData, null, 2));

console.log('✅ 3. bot_ready_pools***.json (PoolManager normalized)');
console.log(`   📊 ${validPools.length} pools ready for bot`);
console.log(`   💡 Use: pools already validated, can skip PoolManager.processPool()\n`);

// FILE 4: Token metadata lookup
const tokenMetadata = new Map();

validPools.forEach(pool => {
    // Base token
    if (pool.baseMint && pool.baseToken?.symbol) {
        tokenMetadata.set(pool.baseMint, {
            mint: pool.baseMint,
            symbol: pool.baseToken.symbol,
            decimals: pool.baseDecimals
        });
    }

    // Quote token
    if (pool.quoteMint && pool.quoteToken?.symbol) {
        tokenMetadata.set(pool.quoteMint, {
            mint: pool.quoteMint,
            symbol: pool.quoteToken.symbol,
            decimals: pool.quoteDecimals
        });
    }
});

fs.writeFileSync('./output/token_metadata***.json', JSON.stringify({
    version: '1.0',
    description: 'Token metadata lookup by mint address',
    totalTokens: tokenMetadata.size,
    tokens: Object.fromEntries(tokenMetadata)
}, null, 2));

console.log('✅ 4. token_metadata***.json');
console.log(`   📊 ${tokenMetadata.size} unique tokens`);
console.log(`   💡 Use: lookup[mintAddress] → {symbol, decimals}\n`);

// ============================================================================
// STEP 4: Integration Test
// ============================================================================

console.log('🧪 Step 5: Testing integration...\n');

// Test 1: PoolAddressRegistry
const testRegistry = new PoolAddressRegistry();
testRegistry.loadFromCache();
console.log(`✅ PoolAddressRegistry: Loaded ${testRegistry.getStats().totalPools} pools`);

// Test 2: Get pools for triangular arbitrage
const solUsdcPools = testRegistry.getPoolsForPair('SOL/USDC');
const bonkSolPools = testRegistry.getPoolsForPair('BONK/SOL');
console.log(`✅ Found ${solUsdcPools.length} SOL/USDC pools, ${bonkSolPools.length} BONK/SOL pools`);

// Test 3: Minimal pool structure
if (solUsdcPools.length > 0) {
    const minimal = testRegistry.getMinimalPool(solUsdcPools[0].poolAddress);
    console.log(`✅ Minimal pool structure: ${minimal?.dex} ${minimal?.poolType} pool`);
    console.log(`   🔗 ${minimal?.baseToken?.symbol}/${minimal?.quoteToken?.symbol}`);
    console.log(`   🚫 Reserves: ${minimal?._needsReserves ? 'NEEDS FETCHING' : 'PRESENT'}`);
}

console.log('');

// ============================================================================
// SUMMARY
// ============================================================================

console.log('🎯 SUMMARY - Complete Flow Ready:');
console.log('');
console.log('📁 FILES CREATED:');
console.log('1. pool_extraction_map***.json      → For reserve fetching');
console.log('2. pool_registry_cache.json         → For PoolAddressRegistry');
console.log('3. bot_ready_pools***.json          → For bot (pre-normalized)');
console.log('4. token_metadata***.json           → For token lookups');
console.log('');
console.log('🔄 BOT FLOW:');
console.log('1. registry.loadFromCache()         → Load static pool data');
console.log('2. registry.getPoolsForPair(pair)   → Find trading opportunities');
console.log('3. fetcher.batchEnrichPools(pools)  → Get fresh reserves');
console.log('4. triangular.findArbitrage(pools)  → Find profitable routes');
console.log('5. executor.executeArb(route)       → Execute trades');
console.log('');
console.log('✨ TOTAL POOLS READY:', validPools.length);
console.log('✨ VALIDATION:', `${((validPools.length / comprehensive.length) * 100).toFixed(1)}% success rate`);
console.log('');
console.log('🚀 Your bot is ready to run!');

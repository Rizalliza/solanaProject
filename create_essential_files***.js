const fs = require('fs');

console.log('🔧 Creating 3 essential files from comprehensive registry...\n');

// Load the comprehensive registry 
const comprehensive = JSON.parse(fs.readFileSync('./output/pool_registry_comprehensive***.json', 'utf8'));
const pools = Array.isArray(comprehensive)
    ? comprehensive.map(pool => ({ poolAddress: pool.id || pool.poolAddress, ...pool }))
    : comprehensive.pools?.map(([address, data]) => ({ poolAddress: address, ...data })) || [];

console.log(`📊 Source: ${pools.length} pools from comprehensive registry\n`);

// ============================================================================
// 1. MINIMAL EXTRACTION MAP - Only what's needed for reserve fetching
// ============================================================================
const extractionMap = pools.map(pool => ({
    poolAddress: pool.poolAddress,
    dex: pool.dex,
    poolType: pool.poolType
}));

fs.writeFileSync('./output/pool_extraction_map***.json', JSON.stringify({
    version: '1.0',
    description: 'Minimal data for reserve extraction - no existing reserves',
    totalPools: extractionMap.length,
    extractionMap
}, null, 2));

console.log('✅ 1. Created pool_extraction_map***.json');
console.log(`   ${extractionMap.length} pools with [poolAddress, dex, poolType] only\n`);

// ============================================================================
// 2. COMPREHENSIVE DATA WITH RESERVES - For bot operation
// ============================================================================
const comprehensiveData = {
    version: '1.0',
    description: 'Complete pool data with reserves for bot operation',
    stats: {
        totalPools: pools.length,
        byDex: {}
    },
    pools: pools
};

// Calculate stats
pools.forEach(pool => {
    const dex = pool.dex || 'unknown';
    comprehensiveData.stats.byDex[dex] = (comprehensiveData.stats.byDex[dex] || 0) + 1;
});

fs.writeFileSync('./output/comprehensive_pool_data***.json', JSON.stringify(comprehensiveData, null, 2));

console.log('✅ 2. Created comprehensive_pool_data***.json');
console.log(`   ${pools.length} pools with complete data including reserves\n`);

// ============================================================================
// 4. UPDATE MAIN CACHE FILE - For PoolAddressRegistry (with ***)
// ============================================================================
const cacheStructure = {
    version: '1.0',
    stats: {
        totalPools: pools.length,
        byType: {},
        byDex: {},
        lastUpdate: new Date().toISOString()
    },
    pools: pools.map(pool => [
        pool.poolAddress,
        pool
    ])
};

// Calculate stats
pools.forEach(pool => {
    const dex = pool.dex || 'unknown';
    const type = pool.poolType || 'unknown';

    cacheStructure.stats.byDex[dex] = (cacheStructure.stats.byDex[dex] || 0) + 1;
    cacheStructure.stats.byType[type] = (cacheStructure.stats.byType[type] || 0) + 1;
});

fs.writeFileSync('./pool_registry_cache***.json', JSON.stringify(cacheStructure, null, 2));

console.log('✅ 4. Updated pool_registry_cache***.json');
console.log(`   ${pools.length} pools in [address, data] format for PoolAddressRegistry\n`);

// ============================================================================
// 3. TOKEN METADATA - Mint, decimals, symbol lookup
// ============================================================================
const tokenMetadata = new Map();

pools.forEach(pool => {
    // Base token
    if (pool.baseMint && pool.baseSymbol) {
        tokenMetadata.set(pool.baseMint, {
            mint: pool.baseMint,
            symbol: pool.baseSymbol,
            decimals: pool.baseDecimals || 9
        });
    }

    // Quote token  
    if (pool.quoteMint && pool.quoteSymbol) {
        tokenMetadata.set(pool.quoteMint, {
            mint: pool.quoteMint,
            symbol: pool.quoteSymbol,
            decimals: pool.quoteDecimals || 6
        });
    }

    // Also handle structured format
    if (pool.baseToken) {
        tokenMetadata.set(pool.baseToken.mint, {
            mint: pool.baseToken.mint,
            symbol: pool.baseToken.symbol,
            decimals: pool.baseToken.decimals
        });
    }

    if (pool.quoteToken) {
        tokenMetadata.set(pool.quoteToken.mint, {
            mint: pool.quoteToken.mint,
            symbol: pool.quoteToken.symbol,
            decimals: pool.quoteToken.decimals
        });
    }
});

const tokenData = {
    version: '1.0',
    description: 'Token metadata lookup by mint address',
    totalTokens: tokenMetadata.size,
    tokens: Object.fromEntries(tokenMetadata)
};

fs.writeFileSync('./output/token_metadata***.json', JSON.stringify(tokenData, null, 2));

console.log('✅ 3. Created token_metadata***.json');
console.log(`   ${tokenMetadata.size} unique tokens with [mint, symbol, decimals]\n`);

// ============================================================================
// SUMMARY
// ============================================================================
console.log('🎯 SUMMARY - 4 Essential Files Created:');
console.log('');
console.log('1. 📦 pool_extraction_map***.json');
console.log('   → Use for: Reserve extraction with minimal data');
console.log('   → Contains: poolAddress, dex, poolType only');
console.log('   → Size: ~30KB (vs 2MB+ comprehensive)');
console.log('');
console.log('2. 🚀 comprehensive_pool_data***.json');
console.log('   → Use for: Bot operation with full data');
console.log('   → Contains: Complete pool info + reserves');
console.log('   → Size: ~2MB+ with all metadata');
console.log('');
console.log('3. 🏷️ token_metadata***.json');
console.log('   → Use for: Token symbol/decimals lookup');
console.log('   → Contains: mint → {symbol, decimals}');
console.log('   → Size: ~50KB with all tokens');
console.log('');
console.log('4. ⚡ pool_registry_cache***.json');
console.log('   → Use for: PoolAddressRegistry main cache');
console.log('   → Contains: [address, data] format');
console.log('   → Size: ~2MB+ optimized for bot loading');
console.log('');
console.log('💡 Now you can clean up all other JSON files safely!');

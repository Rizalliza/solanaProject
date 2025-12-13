// ============================================================================
// DEBUG VERSION - Find Why Pools Aren't Matching Cache
// ============================================================================

const { OptimizedBatchReserveFetcher } = require('./optimizedBatchReserveFetcher.js');

async function debugCacheMismatch(pools) {
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║   🔍 Debug Cache Mismatch                                      ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');
  
  const { Connection } = require('@solana/web3.js');
  const connection = new Connection('https://api.mainnet-beta.solana.com', 'confirmed');
  
  const fetcher = new OptimizedBatchReserveFetcher(connection);
  
  // Pre-load Meteora
  await fetcher.preloadDexData(['meteora']);
  
  console.log('\n📊 ANALYZING YOUR POOLS:\n');
  
  for (let i = 0; i < Math.min(pools.length, 5); i++) {
    const pool = pools[i];
    
    console.log(`\n─────────────────────────────────────────────────────────────`);
    console.log(`Pool ${i + 1}:`);
    console.log(`─────────────────────────────────────────────────────────────`);
    
    // Show pool structure
    console.log('\n🔍 Pool Fields:');
    console.log(`   poolAddress: ${pool.poolAddress}`);
    console.log(`   address: ${pool.address}`);
    console.log(`   id: ${pool.id}`);
    console.log(`   dex: "${pool.dex}"`);
    console.log(`   poolType: "${pool.poolType}"`);
    
    // What address will be used?
    const lookupAddress = pool.poolAddress || pool.address || pool.id;
    console.log(`\n📍 Lookup Address (what we'll search for):`);
    console.log(`   ${lookupAddress}`);
    console.log(`   Type: ${typeof lookupAddress}`);
    console.log(`   Length: ${lookupAddress?.length || 0}`);
    
    // Check if it's in the cache
    const inCache = fetcher.cache.meteoraPools?.has(lookupAddress);
    console.log(`\n💾 In Meteora Cache? ${inCache ? '✅ YES' : '❌ NO'}`);
    
    if (!inCache) {
      // Try to find similar addresses
      console.log(`\n🔍 Searching for similar addresses in cache...`);
      
      const cacheKeys = Array.from(fetcher.cache.meteoraPools?.keys() || []);
      
      // Try substring match
      const substring = lookupAddress.substring(0, 10);
      const similar = cacheKeys.filter(key => key.includes(substring));
      
      if (similar.length > 0) {
        console.log(`   Found ${similar.length} similar addresses starting with ${substring}...`);
        console.log(`   First match: ${similar[0]}`);
        console.log(`   Your address: ${lookupAddress}`);
        console.log(`   Match? ${similar[0] === lookupAddress}`);
      } else {
        console.log(`   No similar addresses found in cache`);
        console.log(`   This pool may not be in Meteora's database!`);
      }
      
      // Show sample cache keys
      console.log(`\n📋 Sample addresses from cache (first 3):`);
      cacheKeys.slice(0, 3).forEach((key, idx) => {
        console.log(`   ${idx + 1}. ${key}`);
      });
    } else {
      console.log(`\n✅ This pool IS in the cache!`);
      const cachedData = fetcher.cache.meteoraPools.get(lookupAddress);
      console.log(`   Cached data keys: ${Object.keys(cachedData).slice(0, 10).join(', ')}`);
      console.log(`   Has reserves? ${!!(cachedData.reserve_x_amount && cachedData.reserve_y_amount)}`);
    }
  }
  
  console.log('\n\n╔════════════════════════════════════════════════════════════════╗');
  console.log('║   📊 Summary                                                    ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');
  
  console.log(`Total pools to check: ${pools.length}`);
  console.log(`Meteora cache size: ${fetcher.cache.meteoraPools?.size || 0}`);
  
  // Check how many would match
  let matches = 0;
  for (const pool of pools) {
    const addr = pool.poolAddress || pool.address || pool.id;
    if (fetcher.cache.meteoraPools?.has(addr)) {
      matches++;
    }
  }
  
  console.log(`Pools that match cache: ${matches}/${pools.length}\n`);
  
  if (matches === 0) {
    console.log('🚨 DIAGNOSIS:\n');
    console.log('Your pools are NOT in the Meteora API database!');
    console.log('This could mean:\n');
    console.log('1. Pool addresses are from a different DEX (not Meteora)');
    console.log('2. Pools are very new (not yet in API)');
    console.log('3. Pools are inactive/deprecated');
    console.log('4. Address format is wrong\n');
    console.log('💡 SOLUTIONS:\n');
    console.log('1. Run detectRealDex.js to verify which DEX these pools belong to');
    console.log('2. Check if pool addresses are correct');
    console.log('3. Try fetching directly from RPC instead of cache\n');
  }
}

// Export
module.exports = { debugCacheMismatch };

// Run if called directly
if (require.main === module) {
  // Test with example pools
  const testPools = [
    {
      poolAddress: '9DiruRpjnAnzhn6ts5HGLouHtJrT1JGsPbXNYCrFz2ad',
      dex: 'meteora',
      poolType: 'dlmm'
    },
    {
      poolAddress: 'AsSyvUnbfaZJPRrNh3kUuvZTeHKoMVWEoHz86f4Q5D9x',
      dex: 'meteora',
      poolType: 'dlmm'
    }
  ];
  
  debugCacheMismatch(testPools)
    .then(() => console.log('✅ Debug complete'))
    .catch(err => console.error('❌ Debug failed:', err));
}

#!/usr/bin/env node
// Comprehensive test runner for pool data validation

const fs = require('fs');
const path = require('path');
const arb = require('./arbFlowPatchUpdated1.js');



// Get pools file from command line
const poolsFile = process.argv[2];

if (!poolsFile) {
  console.error('Usage: node test_runner.js <path_to_pools.json>');
  console.error('Example: node test_runner.js ./pool_registry_cache.json');
  process.exit(1);
}

if (!fs.existsSync(poolsFile)) {
  console.error(`❌ File not found: ${poolsFile}`);
  process.exit(1);
}

console.log('='.repeat(60));
console.log('  COMPREHENSIVE POOL DATA TEST');
console.log('='.repeat(60));
console.log();

// Try to load PoolManager
let PoolManager, PoolAddressRegistry;

try {
  PoolManager = require('./utils/PoolManager.js');
  PoolAddressRegistry = require('./utils/PoolAddressRegistry.js');
} catch (err) {
  console.error('❌ Failed to load required modules:');
  console.error(err.message);
  console.error();
  console.error('Make sure you have:');
  console.error('  1. PoolManager.js in current directory');
  console.error('  2. PoolAddressRegistry.js in current directory');
  console.error('  3. decimal.js installed (npm install decimal.js)');
  process.exit(1);
}

async function runTests() {
  const issues = { critical: [], warnings: [], info: [] };


  (async () => {
    const pools = arb.loadPoolsLocal(); // or wherever you load pools
    const routes = await arb.findTriangularArbitrage_SOL_TOKEN_USDC_SOL(pools, {
      inputSOL: 10,
      maxResults: 5
    });
    console.dir(routes, { depth: null });
  })();


  // Example code showing how to use registry (commented out):
  // const cachedPool = registry.getMinimalPool(poolAddress);
  // const freshPool = await enrichPoolWithFreshData(cachedPool, connection);
  // const quote = processor.processSwap({ pool: freshPool, dx: amount });

  try {
    // Load pools
    console.log(`📂 Loading pools from: ${poolsFile}`);
    const data = JSON.parse(fs.readFileSync(poolsFile, 'utf8'));

    // Handle different data structures
    let pools;
    if (Array.isArray(data)) {
      // Direct array format
      pools = data;
    } else if (data.pools && Array.isArray(data.pools)) {
      // Nested structure with pools property
      const rawPools = data.pools;
      console.log(`📊 Cache info: ${data.stats?.totalPools || rawPools.length} pools, version ${data.version || 'unknown'}`);

      // Check if pools are in tuple format [address, poolData]
      if (rawPools.length > 0 && Array.isArray(rawPools[0]) && rawPools[0].length === 2) {
        // Transform tuple format to pool objects
        pools = rawPools.map(([address, poolData]) => poolData);
        console.log(`🔄 Transformed ${rawPools.length} pool tuples to objects`);
      } else {
        pools = rawPools;
      }
    } else {
      console.error('❌ Pools data is not an array and does not contain a pools property');
      process.exit(1);
    }

    console.log(`✅ Loaded ${pools.length} pools`);
    console.log();

    // Show sample structure
    if (pools.length > 0) {
      console.log('📋 Sample Pool Structure:');
      console.log(JSON.stringify(pools[0], null, 2).substring(0, 600) + '...');
      console.log();
    } else {
      console.log('⚠️  No pools found to test');
      console.log();
      return;
    }
    console.log('-'.repeat(60));
    console.log();

    // Test PoolManager
    console.log('🔍 Testing PoolManager...');
    const manager = new PoolManager({ strict: false, logLevel: 'error' });

    const startTime = Date.now();
    const results = manager.processPools(pools);
    const processingTime = Date.now() - startTime;

    console.log();
    console.log('Results:');
    console.log(`  Total:   ${pools.length}`);
    console.log(`  ✅ Valid:   ${results.valid.length} (${(results.valid.length / pools.length * 100).toFixed(1)}%)`);
    console.log(`  ❌ Invalid: ${results.invalid.length} (${(results.invalid.length / pools.length * 100).toFixed(1)}%)`);
    console.log(`  ⏱️  Time:    ${processingTime}ms`);
    console.log();

    // Validation rate check
    const validRate = results.valid.length / pools.length;
    if (validRate < 0.80) {
      issues.critical.push(`Low validation rate: ${(validRate * 100).toFixed(1)}%`);
    } else if (validRate < 0.90) {
      issues.warnings.push(`Validation rate: ${(validRate * 100).toFixed(1)}% (target: >90%)`);
    }

    // Analyze invalid pools
    if (results.invalid.length > 0) {
      console.log('❌ Invalid Pools Breakdown:');
      console.log();

      const errorCounts = {};
      results.invalid.forEach(inv => {
        inv.errors.forEach(err => {
          errorCounts[err] = (errorCounts[err] || 0) + 1;
        });
      });

      Object.entries(errorCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .forEach(([error, count]) => {
          console.log(`  ${count}x: ${error}`);
        });

      console.log();

      // Check for critical issues
      const critical = ['baseDecimals', 'quoteDecimals', 'poolAddress', 'baseMint', 'quoteMint'];
      critical.forEach(field => {
        const err = `Missing required field: ${field}`;
        if (errorCounts[err] && errorCounts[err] > pools.length * 0.05) {
          issues.critical.push(`${err} affects ${errorCounts[err]} pools`);
        }
      });
    }

    // Analyze valid pools
    if (results.valid.length > 0) {
      console.log('✅ Valid Pools Analysis:');
      console.log();

      const typeD = {}, dexD = {}, decimalD = {};

      results.valid.forEach(p => {
        typeD[p.poolType] = (typeD[p.poolType] || 0) + 1;
        dexD[p.dex] = (dexD[p.dex] || 0) + 1;
        const combo = `${p.baseDecimals}/${p.quoteDecimals}`;
        decimalD[combo] = (decimalD[combo] || 0) + 1;
      });

      console.log('Pool Types:');
      Object.entries(typeD).forEach(([type, count]) => {
        console.log(`  ${type}: ${count}`);
      });

      console.log();
      console.log('DEXes:');
      Object.entries(dexD)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .forEach(([dex, count]) => {
          console.log(`  ${dex}: ${count}`);
        });

      console.log();
      console.log('Decimal Combinations:');
      Object.entries(decimalD)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .forEach(([combo, count]) => {
          console.log(`  ${combo}: ${count}`);
        });

      console.log();
    }

    console.log('-'.repeat(60));
    console.log();

    // Test PoolAddressRegistry
    console.log('🗂️  Testing PoolAddressRegistry...');

    const registry = new PoolAddressRegistry({
      cachePath: './pool_registry_cache.json'
    });

    let registered = 0;
    for (const pool of results.valid) {
      try {
        const staticData = registry.extractStaticData(pool);
        registry.addPool(staticData);
        registered++;
      } catch (err) {
        if (registered === results.valid.length - 1) {
          issues.warnings.push(`Registry extraction failed for last pool: ${err.message}`);
        }
      }
    }

    console.log(`  ✅ Registered: ${registered} pools`);

    const stats = registry.getStats();
    console.log(`  Pairs: ${stats.pairs}`);
    console.log(`  DEXes: ${Object.keys(stats.byDex).length}`);
    console.log();

    // Save cache
    registry.saveToCache();
    console.log(`  💾 Cache saved to: pool_registry_cache.json`);
    console.log();

    // Test cache reload
    const registry2 = new PoolAddressRegistry({
      cachePath: './pool_registry_cache.json'
    });

    registry2.loadFromCache();
    console.log(`  ✅ Cache reload successful: ${registry2.getStats().totalPools} pools`);
    console.log();

    console.log('-'.repeat(60));
    console.log();

    // Test pool type specifics
    console.log('🔬 Testing Pool Type Specifics...');
    console.log();

    ['cpmm', 'clmm', 'dlmm'].forEach(type => {
      const typePools = results.valid.filter(p => p.poolType === type);

      if (typePools.length === 0) {
        console.log(`  ${type.toUpperCase()}: No pools found`);
        return;
      }

      const sample = typePools[0];
      console.log(`  ${type.toUpperCase()} (${typePools.length} pools):`);

      if (type === 'cpmm') {
        const ok = sample.xReserve && sample.yReserve;
        console.log(`    xReserve/yReserve: ${ok ? '✅' : '❌'}`);
      } else if (type === 'clmm') {
        const sqrtOk = sample.sqrtPrice || sample.sqrtPriceCurrent;
        const resOk = sample.xReserve && sample.yReserve;
        console.log(`    sqrtPrice: ${sqrtOk ? '✅' : '⚠️ '}`);
        console.log(`    reserves: ${resOk ? '✅' : '❌'}`);
      } else if (type === 'dlmm') {
        const liqOk = sample.liquidityX && sample.liquidityY;
        const binOk = sample.activeBin !== undefined;
        console.log(`    liquidityX/Y: ${liqOk ? '✅' : '❌'}`);
        console.log(`    activeBin: ${binOk ? '✅' : '⚠️ '}`);
      }
    });

    console.log();
    console.log('='.repeat(60));
    console.log();

    // Final report
    console.log('📊 FINAL REPORT');
    console.log();

    if (issues.critical.length > 0) {
      console.log('🚨 CRITICAL ISSUES:');
      issues.critical.forEach((i, idx) => console.log(`  ${idx + 1}. ${i}`));
      console.log();
    }

    if (issues.warnings.length > 0) {
      console.log('⚠️  WARNINGS:');
      issues.warnings.forEach((i, idx) => console.log(`  ${idx + 1}. ${i}`));
      console.log();
    }

    if (issues.info.length > 0) {
      console.log('ℹ️  INFO:');
      issues.info.forEach((i, idx) => console.log(`  ${idx + 1}. ${i}`));
      console.log();
    }

    // Verdict
    if (validRate > 0.95) {
      console.log('✅ EXCELLENT - Data is production ready!');
    } else if (validRate > 0.85) {
      console.log('⚠️  GOOD - Minor fixes recommended');
    } else if (validRate > 0.70) {
      console.log('⚠️  MODERATE - Review data source');
    } else {
      console.log('🚨 LOW - Data source needs fixes');
    }

    console.log();
    console.log(`Valid Rate: ${(validRate * 100).toFixed(1)}%`);
    console.log(`Ready to Use: ${registered} pools`);
    console.log();

    if (issues.critical.length === 0) {
      console.log('🚀 NEXT STEPS:');
      console.log('  1. Integrate PoolManager into your bot');
      console.log('  2. Use registry cache for fast startup');
      console.log('  3. Implement RPC reserve fetching');
      console.log('  4. Test with processor.js');
      console.log();
    }

  } catch (err) {
    console.error('❌ Test failed:', err.message);
    console.error(err.stack);
    process.exit(1);
  }
}

runTests();

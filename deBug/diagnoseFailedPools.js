// ============================================================================
// DIAGNOSTIC - Why Are 300 Pools Failing?
// ============================================================================
// This will show what data the cache has for failed pools
// ============================================================================

const { EnhancedBatchReserveFetcher } = require('./enhancedBatchReserveFetcher.js');
const { Connection } = require('@solana/web3.js');
const fs = require('fs');
const { loadAllLivePools } = require('./arbFlowLoader.js');

async function diagnoseFailedPools() {
    console.log('╔════════════════════════════════════════════════════════════════╗');
    console.log('║   🔬 Diagnosing Failed Pools                                   ║');
    console.log('╚════════════════════════════════════════════════════════════════╝\n');

    // Load pools
    const { loadAllLivePools } = require('./utils/meteoraLivePools.js');
    const connection = new Connection('https://api.mainnet-beta.solana.com', 'confirmed');


    console.log('📦 Loading pools...\n');
    const allPools = await loadAllLivePools(connection);
    console.log(`Loaded ${allPools.length} pools\n`);

    // Create fetcher
    const fetcher = new EnhancedBatchReserveFetcher(connection);

    // Preload
    const dexList = [...new Set(allPools.map(p => p.dex).filter(Boolean))];
    console.log(`DEXes: ${dexList.join(', ')}\n`);
    await fetcher.preloadDexData(dexList);

    // Check each pool
    const failed = [];
    const success = [];

    console.log('🔍 Analyzing pools...\n');

    for (const pool of allPools) {
        const addr = pool.poolAddress || pool.address || pool.id;
        const dex = (pool.dex || '').toLowerCase();

        // Check if in cache
        const cachedData = fetcher.cache.getPoolData(addr, dex);

        if (!cachedData) {
            failed.push({
                address: addr,
                dex: pool.dex,
                poolType: pool.poolType,
                reason: 'NOT_IN_CACHE'
            });
            continue;
        }

        // Try to extract reserves
        let extracted = false;

        if (dex.includes('meteora')) {
            const xReserve = cachedData.reserve_x_amount || cachedData.reserveX;
            const yReserve = cachedData.reserve_y_amount || cachedData.reserveY;

            if (xReserve && yReserve && xReserve !== '0' && yReserve !== '0') {
                extracted = true;
                success.push({ address: addr, dex: pool.dex, source: 'meteora' });
            } else {
                failed.push({
                    address: addr,
                    dex: pool.dex,
                    poolType: pool.poolType,
                    reason: 'ZERO_RESERVES',
                    data: { xReserve, yReserve }
                });
            }
        }

        if (dex.includes('orca')) {
            const xReserve = cachedData.tokenA?.reserve
                || cachedData.tokenAReserve
                || cachedData.liquidity?.tokenA
                || cachedData.reserveA;

            const yReserve = cachedData.tokenB?.reserve
                || cachedData.tokenBReserve
                || cachedData.liquidity?.tokenB
                || cachedData.reserveB;

            if (xReserve && yReserve && xReserve !== '0' && yReserve !== '0') {
                extracted = true;
                success.push({ address: addr, dex: pool.dex, source: 'orca' });
            } else {
                // Show what fields ARE available
                const availableFields = Object.keys(cachedData).slice(0, 20);

                failed.push({
                    address: addr,
                    dex: pool.dex,
                    poolType: pool.poolType,
                    reason: 'MISSING_RESERVE_FIELDS',
                    data: {
                        availableFields,
                        tokenA: cachedData.tokenA ? 'exists' : 'missing',
                        tokenB: cachedData.tokenB ? 'exists' : 'missing'
                    }
                });
            }
        }

        if (dex.includes('raydium')) {
            const xReserve = cachedData.mintAmountA
                || cachedData.baseReserve
                || cachedData.tokenAAmount
                || cachedData.reserve0;

            const yReserve = cachedData.mintAmountB
                || cachedData.quoteReserve
                || cachedData.tokenBAmount
                || cachedData.reserve1;

            if (xReserve && yReserve && xReserve !== '0' && yReserve !== '0') {
                extracted = true;
                success.push({ address: addr, dex: pool.dex, source: 'raydium' });
            } else {
                const availableFields = Object.keys(cachedData).slice(0, 20);

                failed.push({
                    address: addr,
                    dex: pool.dex,
                    poolType: pool.poolType,
                    reason: 'MISSING_RESERVE_FIELDS',
                    data: { availableFields }
                });
            }
        }
    }

    // Summary
    console.log('\n╔════════════════════════════════════════════════════════════════╗');
    console.log('║   📊 Diagnosis Results                                         ║');
    console.log('╚════════════════════════════════════════════════════════════════╝\n');

    console.log(`Total pools: ${allPools.length}`);
    console.log(`✅ Success: ${success.length}`);
    console.log(`❌ Failed: ${failed.length}\n`);

    // Group failures by reason
    const byReason = {};
    failed.forEach(f => {
        byReason[f.reason] = (byReason[f.reason] || 0) + 1;
    });

    console.log('Failure breakdown:');
    Object.entries(byReason).forEach(([reason, count]) => {
        console.log(`  ${reason}: ${count}`);
    });

    // Group failures by DEX
    const byDex = {};
    failed.forEach(f => {
        byDex[f.dex] = (byDex[f.dex] || 0) + 1;
    });

    console.log('\nFailed by DEX:');
    Object.entries(byDex).forEach(([dex, count]) => {
        console.log(`  ${dex}: ${count}`);
    });

    // Show sample failed pools
    console.log('\n🔍 Sample failed pools (first 5):\n');
    failed.slice(0, 5).forEach((f, i) => {
        console.log(`${i + 1}. ${f.address.substring(0, 20)}...`);
        console.log(`   DEX: ${f.dex}, Type: ${f.poolType}`);
        console.log(`   Reason: ${f.reason}`);
        if (f.data) {
            console.log(`   Data:`, JSON.stringify(f.data, null, 2));
        }
        console.log();
    });

    // Save full report
    fs.writeFileSync(
        './pool_diagnostic_report.json',
        JSON.stringify({ success, failed, summary: { byReason, byDex } }, null, 2)
    );

    console.log('💾 Full report saved to: pool_diagnostic_report.json\n');

    // Recommendations
    console.log('╔════════════════════════════════════════════════════════════════╗');
    console.log('║   💡 Recommendations                                           ║');
    console.log('╚════════════════════════════════════════════════════════════════╝\n');

    if (byReason['ZERO_RESERVES'] > 0) {
        console.log(`⚠️  ${byReason['ZERO_RESERVES']} pools have zero reserves (inactive)`);
        console.log('   → These pools are dead, remove them from your list\n');
    }

    if (byReason['MISSING_RESERVE_FIELDS'] > 0) {
        console.log(`⚠️  ${byReason['MISSING_RESERVE_FIELDS']} pools have data but reserves not extractable`);
        console.log('   → Check pool_diagnostic_report.json for field names');
        console.log('   → May need to add more field name variations\n');
    }

    if (byReason['NOT_IN_CACHE'] > 0) {
        console.log(`⚠️  ${byReason['NOT_IN_CACHE']} pools not in cache at all`);
        console.log('   → These might be very new or unlisted pools');
        console.log('   → Try direct API fallback\n');
    }

    console.log('✅ Diagnosis complete!\n');
}

// Run
if (require.main === module) {
    diagnoseFailedPools()
        .then(() => process.exit(0))
        .catch(err => {
            console.error('❌ Error:', err);
            process.exit(1);
        });
}

module.exports = { diagnoseFailedPools };
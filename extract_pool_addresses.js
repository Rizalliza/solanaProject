#!/usr/bin/env node

/**
 * Pool Address Extractor - Following PoolManager Field Mapping Standards
 * 
 * Purpose: Extract ONLY static pool data that doesn't change (addresses, mints, decimals)
 * This follows your PoolAddressRegistry.js architecture:
 * - Cache STATIC data (addresses, tokens, fees)
 * - Fetch DYNAMIC data (reserves, prices) fresh every time
 */

const fs = require('fs');
const path = require('path');

// Import field mapping from PoolManager for consistency
const FIELD_MAP = {
    poolAddress: ['poolAddress', 'address', 'id', 'pubkey', 'pool_id', 'ammId'],
    poolType: ['poolType', 'type', 'amm_type', 'pool_type', 'kind'],
    dex: ['dex', 'protocol', 'source', 'platform', 'exchange'],

    baseMint: ['baseMint', 'baseToken.mint', 'mint_x', 'tokenMintA', 'coin_mint', 'base_mint'],
    quoteMint: ['quoteMint', 'quoteToken.mint', 'mint_y', 'tokenMintB', 'pc_mint', 'quote_mint'],

    baseSymbol: ['baseSymbol', 'baseToken.symbol', 'symbolA', 'coin_symbol', 'base_symbol'],
    quoteSymbol: ['quoteSymbol', 'quoteToken.symbol', 'symbolB', 'pc_symbol', 'quote_symbol'],

    baseDecimals: ['baseDecimals', 'baseToken.decimals', 'base_decimals', 'coin_decimals', 'decimalsA'],
    quoteDecimals: ['quoteDecimals', 'quoteToken.decimals', 'quote_decimals', 'pc_decimals', 'decimalsB'],

    fee: ['fee', 'feePct', 'feeRate', 'base_fee_percentage', 'raw.base_fee_percentage', 'tradeFeeRate', 'swapFee'],

    // CLMM static fields
    tickSpacing: ['tickSpacing', 'tick_spacing'],

    // DLMM static fields  
    binStep: ['binStep', 'bin_step', 'raw.bin_step', 'step'],

    // Program IDs for instruction building
    programId: ['programId', 'program_id', 'ammProgramId'],
};

/**
 * Extract field using PoolManager-compatible field mapping
 */
function extractField(pool, fieldName) {
    const variants = FIELD_MAP[fieldName];
    if (!variants) return undefined;

    for (const variant of variants) {
        const parts = variant.split('.');
        let value = pool;

        for (const part of parts) {
            if (value && typeof value === 'object') {
                value = value[part];
            } else {
                value = undefined;
                break;
            }
        }

        if (value !== undefined && value !== null) {
            return value;
        }

        // Check raw object if present
        if (pool.raw) {
            let rawValue = pool.raw;
            for (const part of parts) {
                if (rawValue && typeof rawValue === 'object') {
                    rawValue = rawValue[part];
                } else {
                    rawValue = undefined;
                    break;
                }
            }

            if (rawValue !== undefined && rawValue !== null) {
                return rawValue;
            }
        }
    }

    return undefined;
}

/**
 * Extract ONLY static data from pool (no reserves, no dynamic fields)
 */
function extractStaticPoolData(rawPool) {
    const poolAddress = extractField(rawPool, 'poolAddress');
    if (!poolAddress) {
        throw new Error('Missing pool address');
    }

    const poolType = (extractField(rawPool, 'poolType') || 'cpmm').toLowerCase();
    const dex = (extractField(rawPool, 'dex') || 'unknown').toLowerCase();

    const baseMint = extractField(rawPool, 'baseMint');
    const quoteMint = extractField(rawPool, 'quoteMint');

    if (!baseMint || !quoteMint) {
        throw new Error(`Missing token mints for pool ${poolAddress}`);
    }

    const baseDecimals = extractField(rawPool, 'baseDecimals');
    const quoteDecimals = extractField(rawPool, 'quoteDecimals');

    if (baseDecimals === undefined || quoteDecimals === undefined) {
        throw new Error(`Missing decimals for pool ${poolAddress}`);
    }

    // Normalize fee 
    let fee = extractField(rawPool, 'fee');
    if (fee !== undefined) {
        if (fee > 0 && fee <= 1) {
            // Good format (0.0025 = 0.25%)
        } else if (fee > 1 && fee <= 100) {
            // Percentage format 
            fee = fee / 100;
        } else if (fee > 100) {
            // Basis points
            fee = fee / 10000;
        }
    } else {
        fee = 0;
    }

    return {
        // Identification (STATIC)
        poolAddress,
        poolType,
        dex,

        // Tokens (STATIC - don't change)
        baseMint,
        quoteMint,
        baseSymbol: extractField(rawPool, 'baseSymbol') || 'UNKNOWN',
        quoteSymbol: extractField(rawPool, 'quoteSymbol') || 'UNKNOWN',
        baseDecimals,
        quoteDecimals,

        // Fee (STATIC - doesn't change frequently)
        fee,

        // Type-specific static data
        tickSpacing: poolType === 'clmm' ? extractField(rawPool, 'tickSpacing') : undefined,
        binStep: poolType === 'dlmm' ? extractField(rawPool, 'binStep') : undefined,
        programId: extractField(rawPool, 'programId'),

        // Trading pair identifier
        pair: `${extractField(rawPool, 'baseSymbol') || 'UNK'}/${extractField(rawPool, 'quoteSymbol') || 'UNK'}`,

        // Metadata
        addedAt: Date.now(),

        // Mark as static data (no reserves)
        _isStaticData: true,
        _needsLiveReserves: true
    };
}

/**
 * Main extraction function
 */
function extractPoolAddresses(inputFile = 'pool_registry_cache_CLEANED***.json') {
    console.log('🔧 Extracting pool addresses using PoolManager field mapping...');
    console.log(`📂 Reading from: ${inputFile}`);

    try {
        // Read the cleaned cache
        const cacheData = JSON.parse(fs.readFileSync(inputFile, 'utf8'));

        console.log(`📊 Cache stats:`, cacheData.stats || 'No stats available');

        // Extract pool addresses following your PoolManager structure
        const staticPools = [];
        const errors = [];
        let processed = 0;
        let success = 0;

        // Handle both array format and registry format
        let poolsArray;
        if (Array.isArray(cacheData)) {
            poolsArray = cacheData;
        } else if (cacheData.pools && Array.isArray(cacheData.pools)) {
            // Registry cache format: [[address, data], [address, data], ...]
            poolsArray = cacheData.pools.map(entry => {
                if (Array.isArray(entry) && entry.length >= 2) {
                    const poolData = entry[1];
                    // Ensure poolAddress is set
                    if (!poolData.poolAddress && entry[0]) {
                        poolData.poolAddress = entry[0];
                    }
                    return poolData;
                }
                return entry;
            });
        } else {
            throw new Error('Invalid data format - expected array or {pools: array}');
        }

        console.log(`📦 Processing ${poolsArray.length} pools...`);

        for (const rawPool of poolsArray) {
            processed++;

            try {
                const staticData = extractStaticPoolData(rawPool);
                staticPools.push(staticData);
                success++;

                if (success % 50 === 0) {
                    console.log(`   Processed ${success}/${poolsArray.length}...`);
                }
            } catch (error) {
                errors.push({
                    pool: rawPool?.poolAddress || rawPool?.id || 'unknown',
                    error: error.message
                });
            }
        }

        // Create outputs in sequential order
        const addressOnlyList = staticPools.map(p => p.poolAddress);

        // 1. Pool addresses only (for quick lookups)
        fs.writeFileSync('01_pool_addresses_only.json', JSON.stringify(addressOnlyList, null, 2));

        // 2. Static pool data (ready for live reserve enrichment)
        fs.writeFileSync('02_static_pool_data.json', JSON.stringify(staticPools, null, 2));

        // 3. Pool metadata (for debugging)
        const metadata = {
            totalPools: staticPools.length,
            extractedAt: new Date().toISOString(),
            source: inputFile,
            byType: {},
            byDex: {},
            byPair: {},
            errors: errors.length,
            success: success,
            processed: processed
        };

        // Calculate breakdowns
        staticPools.forEach(pool => {
            metadata.byType[pool.poolType] = (metadata.byType[pool.poolType] || 0) + 1;
            metadata.byDex[pool.dex] = (metadata.byDex[pool.dex] || 0) + 1;
            metadata.byPair[pool.pair] = (metadata.byPair[pool.pair] || 0) + 1;
        });

        fs.writeFileSync('02_static_pool_metadata.json', JSON.stringify(metadata, null, 2));

        // Log results
        console.log(`✅ Successfully extracted ${success}/${processed} pools`);
        console.log(`📁 Created: 01_pool_addresses_only.json (${addressOnlyList.length} addresses)`);
        console.log(`📁 Created: 02_static_pool_data.json (full static data)`);
        console.log(`📁 Created: 02_static_pool_metadata.json (breakdown & stats)`);

        console.log(`📊 DEX Breakdown:`, metadata.byDex);
        console.log(`🏗️  Type Breakdown:`, metadata.byType);

        if (errors.length > 0) {
            console.log(`⚠️  ${errors.length} pools had errors:`);
            errors.slice(0, 5).forEach(e => {
                console.log(`   ${e.pool}: ${e.error}`);
            });
            if (errors.length > 5) {
                console.log(`   ... and ${errors.length - 5} more`);
            }
        }

        return { staticPools, addressOnlyList, metadata, errors };

    } catch (error) {
        console.error('❌ Error extracting pool addresses:', error.message);
        throw error;
    }
}

// CLI usage
if (require.main === module) {
    const inputFile = process.argv[2] || 'pool_registry_cache_CLEANED***.json';

    if (!fs.existsSync(inputFile)) {
        console.error(`❌ Input file not found: ${inputFile}`);
        console.log(`Available cache files:`);
        const files = fs.readdirSync('.').filter(f => f.includes('cache') && f.endsWith('.json'));
        files.forEach(f => console.log(`  ${f}`));
        process.exit(1);
    }

    try {
        extractPoolAddresses(inputFile);
        console.log(`\n🎯 Next steps:`);
        console.log(`   1. Use 01_pool_addresses_only.json for address lists`);
        console.log(`   2. Use 02_static_pool_data.json as input for live reserve fetching`);
        console.log(`   3. Fetch fresh reserves to create 03_pools_with_live_data.json`);
    } catch (error) {
        console.error('💥 Extraction failed:', error.message);
        process.exit(1);
    }
}

module.exports = { extractPoolAddresses, extractStaticPoolData, extractField };

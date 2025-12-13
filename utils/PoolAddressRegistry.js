// ================================
// PoolAddressRegistry.js
// Static Pool Data Cache
// ================================
const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');

/**
 * POOL ADDRESS REGISTRY
 * 
 * Purpose: Cache STATIC pool data (addresses, mints, decimals)
 * Fetch DYNAMIC data (reserves, prices) fresh every time
 * 
 * Why?
 * - Pool addresses don't change → safe to cache
 * - Token mints don't change → safe to cache  
 * - Decimals don't change → safe to cache
 * - Reserves change constantly → MUST fetch fresh
 * - Prices derived from reserves → MUST calculate fresh
 * 
 * Usage:
 *   const registry = new PoolAddressRegistry();
 *   await registry.loadFromJSON('./pools.json');
 *   
 *   // Get static data (from cache)
 *   const poolInfo = registry.getPool(poolAddress);
 *   
 *   // Fetch fresh reserves
 *   const reserves = await fetchFreshReserves(connection, poolAddress);
 */

class PoolAddressRegistry {
  constructor(opts = {}) {
    this.cachePath = opts.cachePath || './pool_registry_cache.json';
    this.pools = new Map(); // poolAddress -> static data
    this.byPair = new Map(); // 'SOL/USDC' -> [poolAddress1, poolAddress2, ...]
    this.byDex = new Map(); // 'raydium' -> [poolAddress1, poolAddress2, ...]
    this.byType = new Map(); // 'clmm' -> [poolAddress1, poolAddress2, ...]

    this.stats = {
      totalPools: 0,
      byType: {},
      byDex: {},
      lastUpdate: null
    };
  }

  // ====================================
  // 1. MINIMAL POOL STRUCTURE
  // ====================================

  /**
   * Extract ONLY static fields from raw pool data
   * This is what gets cached - NO reserves, NO prices
   */
  extractStaticData(rawPool) {
    // Use PoolManager field extraction if available
    const extractField = (fieldName) => {
      // Try multiple known field variants
      const variants = {
        poolAddress: ['poolAddress', 'id', 'address', 'pubkey', 'pool_id', 'ammId'],
        poolType: ['poolType', 'type', 'amm_type', 'pool_type', 'kind'],
        dex: ['dex', 'protocol', 'source', 'platform'],

        baseMint: ['baseMint', 'baseToken.mint', 'mint_x', 'tokenMintA', 'coin_mint'],
        quoteMint: ['quoteMint', 'quoteToken.mint', 'mint_y', 'tokenMintB', 'pc_mint'],

        baseSymbol: ['baseSymbol', 'baseToken.symbol', 'symbolA', 'coin_symbol'],
        quoteSymbol: ['quoteSymbol', 'quoteToken.symbol', 'symbolB', 'pc_symbol'],

        baseDecimals: ['baseDecimals', 'baseToken.decimals', 'base_decimals', 'decimalsA'],
        quoteDecimals: ['quoteDecimals', 'quoteToken.decimals', 'quote_decimals', 'decimalsB'],

        fee: ['fee', 'feePct', 'feeRate', 'base_fee_percentage', 'tradeFeeRate'],

        // CLMM specific (static)
        tickSpacing: ['tickSpacing', 'tick_spacing'],

        // DLMM specific (static)
        binStep: ['binStep', 'bin_step'],

        // Program IDs (for building swap instructions)
        programId: ['programId', 'program_id', 'ammProgramId'],
      };

      const variantList = variants[fieldName];
      if (!variantList) return undefined;

      for (const variant of variantList) {
        const parts = variant.split('.');
        let value = rawPool;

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

        // Also check raw object
        if (rawPool.raw) {
          let rawValue = rawPool.raw;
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
    };

    // Extract static fields only
    const poolAddress = extractField('poolAddress');
    if (!poolAddress) {
      throw new Error('Missing pool address');
    }

    const poolType = (extractField('poolType') || 'cpmm').toLowerCase();
    const dex = (extractField('dex') || 'unknown').toLowerCase();

    const baseMint = extractField('baseMint');
    const quoteMint = extractField('quoteMint');

    if (!baseMint || !quoteMint) {
      throw new Error(`Missing token mints for pool ${poolAddress}`);
    }

    const baseDecimals = extractField('baseDecimals');
    const quoteDecimals = extractField('quoteDecimals');

    if (baseDecimals === undefined || quoteDecimals === undefined) {
      throw new Error(`Missing decimals for pool ${poolAddress}`);
    }

    // Convert fee from basis points or percentage if needed
    let fee = extractField('fee');
    if (fee !== undefined) {
      // Already in decimal format (0.0025 for 0.25%)
      if (fee > 0 && fee <= 1) {
        // Good format, keep as is
      } else if (fee > 1 && fee <= 100) {
        // Percentage format (0.15 = 0.15%) - Meteora uses this
        fee = fee / 100;
      } else if (fee > 100) {
        // Basis points (25 = 0.25%)
        fee = fee / 10000;
      }
    } else {
      fee = 0;
    }

    return {
      // Identification
      poolAddress,
      poolType,
      dex,

      // Tokens (STATIC)
      baseMint: extractField('baseMint'),
      quoteMint: extractField('quoteMint'),
      baseSymbol: extractField('baseSymbol'),
      quoteSymbol: extractField('quoteSymbol'),
      baseDecimals: extractField('baseDecimals'),
      quoteDecimals: extractField('quoteDecimals'),

      // Fee (STATIC)
      fee: fee || 0,

      // Type-specific static data
      tickSpacing: poolType === 'clmm' ? extractField('tickSpacing') : undefined,
      binStep: poolType === 'dlmm' ? extractField('binStep') : undefined,



      // Program ID for swap instructions
      // Program ID for swap instructions
      programId: extractField('programId'),
      programId: {
        raydium: {
          ammV4: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
          clmm: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
          cpmm: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
          stableSwap: '5quBtoiQqxF9Jv6KYKctB59NT3gtJD2Y65kdnB1Uev3h',
          launchLab: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj',
        },
        orca: {
          whirlpool: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
          aquafarm: '82yxjeMsvaURa4MbZZ7WZZHfobirZYkH1zF8fmeGtyaQ'
        },
        meteora: {
          dlmm: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
          dammv1: 'METAmTMXwdb8gYzyCPfXXFmZZw4rUsXX58PNsDg7zjL',
          dammv2: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
          dynamicVaults: '24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi'
        },
      },
      // Metadata
      addedAt: Date.now(),

      // Create pair identifier
      pair: `${extractField('baseSymbol')}/${extractField('quoteSymbol')}`,
    };
  }

  // ====================================
  // 2. REGISTRY MANAGEMENT
  // ====================================

  /**
   * Add pool to registry
   */
  addPool(staticData) {
    const { poolAddress, poolType, dex, pair } = staticData;

    // Store in main map
    this.pools.set(poolAddress, staticData);

    // Index by pair
    if (!this.byPair.has(pair)) {
      this.byPair.set(pair, []);
    }
    this.byPair.get(pair).push(poolAddress);

    // Index by DEX
    if (!this.byDex.has(dex)) {
      this.byDex.set(dex, []);
    }
    this.byDex.get(dex).push(poolAddress);

    // Index by type
    if (!this.byType.has(poolType)) {
      this.byType.set(poolType, []);
    }
    this.byType.get(poolType).push(poolAddress);

    // Update stats
    this.stats.totalPools++;
    this.stats.byType[poolType] = (this.stats.byType[poolType] || 0) + 1;
    this.stats.byDex[dex] = (this.stats.byDex[dex] || 0) + 1;
  }

  /**
   * Get pool static data
   */
  getPool(poolAddress) {

    return this.pools.get(poolAddress);
  }

  /**
   * Get all pools for a trading pair
   */
  getPoolsForPair(pair) {
    const addresses = this.byPair.get(pair) || [];
    return addresses.map(addr => this.pools.get(addr));
  }

  /**
   * Get all pools from a DEX
   */
  getPoolsByDex(dex) {
    const addresses = this.byDex.get(dex.toLowerCase()) || [];
    return addresses.map(addr => this.pools.get(addr));
  }

  /**
   * Get all pools of a type
   */
  getPoolsByType(type) {
    const addresses = this.byType.get(type.toLowerCase()) || [];
    return addresses.map(addr => this.pools.get(addr));
  }

  /**
   * Get all pool addresses
   */
  getAllAddresses() {
    return Array.from(this.pools.keys());
  }

  /**
   * Get all pools
   */
  getAllPools() {
    return Array.from(this.pools.values());
  }

  // ====================================
  // 3. BATCH LOADING
  // ====================================

  /**
   * Load pools from JSON file and extract static data
   */
  async loadFromJSON(filePath) {
    console.log(`Loading pools from ${filePath}...`);

    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      throw new Error('Expected array of pools');
    }

    let successCount = 0;
    let failCount = 0;
    const errors = [];

    for (const rawPool of parsed) {
      try {
        const staticData = this.extractStaticData(rawPool);
        this.addPool(staticData);
        successCount++;
      } catch (err) {
        failCount++;
        errors.push({
          pool: rawPool.id || rawPool.address || 'unknown',
          error: err.message
        });
      }
    }

    this.stats.lastUpdate = Date.now();

    console.log(`Loaded ${successCount} pools, ${failCount} failed`);

    if (failCount > 0 && failCount < 10) {
      console.log('\nFirst few errors:');
      errors.slice(0, 5).forEach(e => {
        console.log(`  ${e.pool}: ${e.error}`);
      });
    }

    return {
      success: successCount,
      failed: failCount,
      errors: errors
    };
  }

  // ====================================
  // 4. PERSISTENCE
  // ====================================

  /**
   * Save registry to disk
   */
  saveToCache() {
    const data = {
      version: '1.0',
      stats: this.stats,
      pools: Array.from(this.pools.entries())
    };

    fs.writeFileSync(this.cachePath, JSON.stringify(data, null, 2));
    console.log(`Saved ${this.stats.totalPools} pools to ${this.cachePath}`);
  }

  /**
   * Load registry from disk
   */
  loadFromCache() {
    if (!fs.existsSync(this.cachePath)) {
      console.log('No cache file found');
      return false;
    }

    const raw = fs.readFileSync(this.cachePath, 'utf8');
    const data = JSON.parse(raw);

    this.stats = data.stats;

    // Rebuild maps
    this.pools.clear();
    this.byPair.clear();
    this.byDex.clear();
    this.byType.clear();

    for (const [address, poolData] of data.pools) {
      this.pools.set(address, poolData);

      // Rebuild indexes
      const { poolType, dex, pair } = poolData;

      if (!this.byPair.has(pair)) this.byPair.set(pair, []);
      this.byPair.get(pair).push(address);

      if (!this.byDex.has(dex)) this.byDex.set(dex, []);
      this.byDex.get(dex).push(address);

      if (!this.byType.has(poolType)) this.byType.set(poolType, []);
      this.byType.get(poolType).push(address);
    }

    console.log(`Loaded ${this.pools.size} pools from cache`);
    return true;
  }

  // ====================================
  // 5. UTILITIES
  // ====================================

  /**
   * Get registry statistics
   */
  getStats() {
    return {
      ...this.stats,
      pairs: this.byPair.size,
      dexes: this.byDex.size
    };
  }

  /**
   * Export minimal structure for a pool (for use with live reserve fetching)
   */
  getMinimalPool(poolAddress) {
    const staticData = this.pools.get(poolAddress);
    if (!staticData) return null;

    // Return structure ready to receive fresh reserves
    return {
      // Static data from registry
      poolAddress: staticData.poolAddress,
      poolType: staticData.poolType,
      dex: staticData.dex,

      baseToken: {
        mint: staticData.baseMint,
        symbol: staticData.baseSymbol,
        decimals: staticData.baseDecimals
      },

      quoteToken: {
        mint: staticData.quoteMint,
        symbol: staticData.quoteSymbol,
        decimals: staticData.quoteDecimals
      },

      // Shortcuts
      baseMint: staticData.baseMint,
      quoteMint: staticData.quoteMint,
      baseDecimals: staticData.baseDecimals,
      quoteDecimals: staticData.quoteDecimals,

      fee: staticData.fee,
      tickSpacing: staticData.tickSpacing,
      binStep: staticData.binStep,
      programId: staticData.programId,

      // Placeholders for fresh data (to be filled)
      xReserve: null,
      yReserve: null,
      liquidityX: null,
      liquidityY: null,
      sqrtPrice: null,
      tick: null,
      activeBin: null,

      // Metadata
      _fromRegistry: true,
      _needsReserves: true
    };
  }

  /**
   * Create enriched pool object with fresh reserves
   */
  enrichWithReserves(poolAddress, reserves) {
    const minimal = this.getMinimalPool(poolAddress);
    if (!minimal) return null;

    // Add fresh reserve data based on pool type
    if (minimal.poolType === 'dlmm') {
      minimal.liquidityX = reserves?.liquidityX || reserves?.xReserve;
      minimal.liquidityY = reserves?.liquidityY || reserves?.yReserve;
      minimal.activeBin = reserves?.activeBin;
      minimal.bins = reserves?.bins;
    } else if (minimal.poolType === 'clmm') {
      minimal.xReserve = reserves?.xReserve;
      minimal.yReserve = reserves?.yReserve;
      minimal.sqrtPrice = reserves?.sqrtPrice;
      minimal.tick = reserves?.tick;
      minimal.liquidity = reserves?.liquidity;
      minimal.segments = reserves?.segments;
    } else if (minimal.poolType === 'cpmm') {
      // CPMM: reserves come from RPC result (reserves) or leave null if not provided
      minimal.xReserve = reserves?.xReserve ?? reserves?.reserveA ?? null;
      minimal.yReserve = reserves?.yReserve ?? reserves?.reserveB ?? null;

      // For CPMM, reserves are the core data - all prices calculated from these
      minimal.baseReserve = minimal.xReserve;
      minimal.quoteReserve = minimal.yReserve;

      // CPMM doesn't need complex state like CLMM/DLMM - just reserves and fee
      minimal._isSimpleCPMM = true;
    } else {
      minimal.xReserve = reserves?.xReserve ?? reserves?.reserveA ?? null;
      minimal.yReserve = reserves?.yReserve ?? reserves?.reserveB ?? null;
    }

    minimal._needsReserves = false;
    minimal._reservesFetchedAt = Date.now();

    return minimal;
  }
}

// ====================================
// 6. EXAMPLE USAGE
// ====================================

/**
 * Example: How to use registry with fresh reserve fetching
 */
async function exampleUsage(connection) {
  // Initialize registry
  const registry = new PoolAddressRegistry({
    cachePath: './pool_registry_cache.json'
  });

  // Load pools from JSON (one-time or periodic)
  await registry.loadFromJSON('./output/fixedReservePool.json');

  // Save to cache
  registry.saveToCache();

  // Later, load from cache (instant)
  registry.loadFromCache();

  // Get all SOL/USDC pools
  const solUsdcPools = registry.getPoolsForPair('SOL/USDC');
  console.log(`Found ${solUsdcPools.length} SOL/USDC pools`);

  // For each pool, fetch fresh reserves
  for (const poolStatic of solUsdcPools) {
    // Get minimal structure
    const minimal = registry.getMinimalPool(poolStatic.poolAddress);

    // Fetch fresh reserves from RPC
    const freshReserves = await fetchPoolReservesFromRPC(
      connection,
      poolStatic.poolAddress,
      poolStatic.poolType
    );

    // Enrich with fresh data
    const fullPool = registry.enrichWithReserves(
      poolStatic.poolAddress,
      freshReserves
    );

    // Now ready to process
    console.log(`Pool ${fullPool.poolAddress}: ${fullPool.xReserve} / ${fullPool.yReserve}`);
  }
}

/**
 * Placeholder for RPC reserve fetching
 * (You need to implement this based on your DEX SDKs)
 */
async function fetchPoolReservesFromRPC(connection, poolAddress, poolType) {
  // This is where you'd call actual RPC/SDK methods
  // Example:

  if (poolType === 'cpmm') {
    // Raydium CPMM
    const accountInfo = await connection.getAccountInfo(poolAddress);
    // ... decode reserves from account data
    return {
      xReserve: '...',
      yReserve: '...'
    };
  }

  if (poolType === 'clmm') {
    // Orca Whirlpool SDK
    // const whirlpool = await whirlpoolClient.getPool(poolAddress);
    return {
      xReserve: '...',
      yReserve: '...',
      sqrtPrice: '...',
      tick: '...',
      liquidity: '...'
    };
  }

  if (poolType === 'dlmm') {
    // Meteora DLMM SDK
    // const lbPair = await dlmmClient.getPair(poolAddress);
    return {
      liquidityX: '...',
      liquidityY: '...',
      activeBin: '...',
      bins: []
    };
  }
}
module.exports = PoolAddressRegistry;
module.exports.exampleUsage = exampleUsage;
module.exports.fetchPoolReservesFromRPC = fetchPoolReservesFromRPC;

//  node PoolAddressRegistry.js
/*
function getPoolTokenInfo(pool) {

  function isValidBase58Address(address) {

    function safeStr(v) { if (v === undefined || v === null) return ''; return String(v); }
    function normalizePool(raw) {
      function selectPoolsForPair(pools, pair, opts = {}) {
      */

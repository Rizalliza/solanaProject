// ================================
// PoolManager.js - Traffic Controller
// ================================
const Decimal = require("decimal.js");

/**
 * POOL MANAGER - Central traffic controller for all pool operations
 * 
 * Responsibilities:
 * 1. Normalize field names from different DEXes (tokenMintA vs tokenA vs symbolA)
 * 2. Validate required fields per pool type
 * 3. Sanitize data (NaN, null, corrupt values)
 * 4. Detect and verify pool types
 * 5. Filter invalid pools
 * 6. Route to correct processing engines
 * 
 * Usage:
 *   const manager = new PoolManager();
 *   const normalized = manager.processPool(rawPool);
 *   if (normalized.valid) {
 *     const result = await manager.executeSwap(normalized, amount);
 *   }
 */

class PoolManager {
  constructor(opts = {}) {
    this.strict = opts.strict ?? true; // Reject invalid pools vs warn and skip
    this.logLevel = opts.logLevel || 'warn'; // 'error' | 'warn' | 'info' | 'debug'
    this.stats = {
      totalProcessed: 0,
      validPools: 0,
      invalidPools: 0,
      typeDetectionFailures: 0,
      fieldNormalizationIssues: 0
    };
  }

  // ====================================
  // 1. FIELD MAPPING - Handle All Variants
  // ====================================

  /**
   * Map of all possible field name variants across DEXes
   * Key = standardized field name
   * Value = array of possible variants
   */
  static FIELD_MAP = {
    // Pool identification
    poolAddress: ['poolAddress', 'address', 'id', 'pubkey', 'pool_id', 'ammId'],

    // Pool type
    poolType: ['poolType', 'type', 'amm_type', 'pool_type', 'kind'],

    // DEX
    dex: ['dex', 'protocol', 'source', 'platform', 'exchange'],

    // Base token fields
    baseMint: ['baseMint', 'baseToken.mint', 'mint_x', 'tokenMintA', 'coin_mint', 'base_mint'],
    baseSymbol: ['baseSymbol', 'baseToken.symbol', 'symbolA', 'coin_symbol', 'base_symbol'],
    baseDecimals: ['baseDecimals', 'baseToken.decimals', 'base_decimals', 'coin_decimals', 'decimalsA'],

    // Quote token fields
    quoteMint: ['quoteMint', 'quoteToken.mint', 'mint_y', 'tokenMintB', 'pc_mint', 'quote_mint'],
    quoteSymbol: ['quoteSymbol', 'quoteToken.symbol', 'symbolB', 'pc_symbol', 'quote_symbol'],
    quoteDecimals: ['quoteDecimals', 'quoteToken.decimals', 'quote_decimals', 'pc_decimals', 'decimalsB'],

    // CPMM reserves (also used as CLMM fallback)
    xReserve: ['xReserve', 'reserve_x', 'reserve_x_amount', 'raw.reserve_x_amount', 'baseReserve', 'coin_amount', 'reserve0'],
    yReserve: ['yReserve', 'reserve_y', 'reserve_y_amount', 'raw.reserve_y_amount', 'quoteReserve', 'pc_amount', 'reserve1'],

    // DLMM specific (Meteora format)
    liquidityX: ['liquidityX', 'liquidity_x', 'raw.reserve_x_amount', 'xReserve', 'reserve_x', 'baseReserve'],
    liquidityY: ['liquidityY', 'liquidity_y', 'raw.reserve_y_amount', 'yReserve', 'reserve_y', 'quoteReserve'],
    activeBin: ['activeBin', 'active_bin', 'activeBinId', 'currentBin', 'raw.active_bin'],
    binStep: ['binStep', 'bin_step', 'raw.bin_step', 'step'],
    bins: ['bins', 'dlmm.bins', 'liquidity_bins', 'raw.bins'],

    // CLMM specific
    sqrtPrice: ['sqrtPrice', 'sqrtPriceCurrent', 'sqrt_price', 'sqrtPriceX64', 'current_sqrt_price'],
    tick: ['tick', 'tickCurrent', 'current_tick', 'tickIndex'],
    tickSpacing: ['tickSpacing', 'tick_spacing'],
    liquidity: ['liquidity', 'total_liquidity', 'currentLiquidity'],
    segments: ['segments', 'clmm.segments', 'ticks'],

    // Common fields
    fee: ['fee', 'feePct', 'feeRate', 'base_fee_percentage', 'raw.base_fee_percentage', 'tradeFeeRate', 'swapFee'],
    tvl: ['tvl', 'liquidity', 'totalValueLocked', 'total_value_locked'],
    volume24h: ['volume24h', 'volume_24h', 'trade_volume_24h', 'dailyVolume'],
  };

  /**
   * Extract a field value trying all known variants
   */
  extractField(pool, fieldName) {
    const variants = PoolManager.FIELD_MAP[fieldName];
    if (!variants) return undefined;

    for (const variant of variants) {
      // Handle nested fields like 'baseToken.decimals'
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

      // Also check raw object if present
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

  // ====================================
  // 2. DATA SANITIZATION
  // ====================================

  /**
   * Sanitize a value - check for NaN, null, negative, etc.
   */
  sanitizeValue(value, opts = {}) {
    const { type = 'string', allowZero = false, allowNegative = false } = opts;

    if (value === undefined || value === null) {
      return { valid: false, value: null, reason: 'null/undefined' };
    }

    if (type === 'number' || type === 'decimal') {
      // Convert to Decimal for validation
      let decimal;
      try {
        decimal = new Decimal(value);
      } catch (e) {
        return { valid: false, value: null, reason: 'not a valid number' };
      }

      if (!decimal.isFinite()) {
        return { valid: false, value: null, reason: 'infinite' };
      }

      if (decimal.isNaN()) {
        return { valid: false, value: null, reason: 'NaN' };
      }

      if (!allowZero && decimal.isZero()) {
        return { valid: false, value: null, reason: 'zero not allowed' };
      }

      if (!allowNegative && decimal.isNegative()) {
        return { valid: false, value: null, reason: 'negative not allowed' };
      }

      return { valid: true, value: decimal.toString(), sanitized: decimal };
    }

    if (type === 'string') {
      const str = String(value).trim();
      if (str.length === 0) {
        return { valid: false, value: null, reason: 'empty string' };
      }
      return { valid: true, value: str };
    }

    if (type === 'address') {
      const str = String(value).trim();

      // Solana address validation (base58, 32-44 chars)
      const base58Regex = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
      if (!base58Regex.test(str)) {
        return { valid: false, value: null, reason: 'invalid base58 address' };
      }

      return { valid: true, value: str };
    }

    return { valid: true, value };
  }

  // ====================================
  // 3. POOL TYPE DETECTION
  // ====================================

  /**
   * Detect pool type based on fields present (not labels)
   */
  detectPoolType(pool) {
    const labelType = (this.extractField(pool, 'poolType') || '').toLowerCase();
    const dex = (this.extractField(pool, 'dex') || '').toLowerCase();

    // DLMM detection (most specific)
    const hasDLMMFields = {
      activeBin: this.extractField(pool, 'activeBin') !== undefined,
      binStep: this.extractField(pool, 'binStep') !== undefined,
      bins: Array.isArray(this.extractField(pool, 'bins')),
      liquidityX: this.extractField(pool, 'liquidityX') !== undefined,
      liquidityY: this.extractField(pool, 'liquidityY') !== undefined,
    };

    const dlmmScore = Object.values(hasDLMMFields).filter(Boolean).length;

    // CLMM detection
    const hasCLMMFields = {
      sqrtPrice: this.extractField(pool, 'sqrtPrice') !== undefined,
      tick: this.extractField(pool, 'tick') !== undefined,
      tickSpacing: this.extractField(pool, 'tickSpacing') !== undefined,
      segments: Array.isArray(this.extractField(pool, 'segments')),
    };

    const clmmScore = Object.values(hasCLMMFields).filter(Boolean).length;

    // CPMM detection
    const hasCPMMFields = {
      xReserve: this.extractField(pool, 'xReserve') !== undefined,
      yReserve: this.extractField(pool, 'yReserve') !== undefined,
    };

    // Decision logic: DLMM > CLMM > CPMM (by specificity)

    // DLMM: activeBin is unique identifier
    if (hasDLMMFields.activeBin || hasDLMMFields.binStep) {
      return {
        type: 'dlmm',
        confidence: dlmmScore >= 2 ? 'high' : 'medium',
        score: dlmmScore,
        fields: hasDLMMFields
      };
    }

    // Label hints for DLMM
    if (labelType.includes('dlmm') || labelType === 'lb' || labelType === 'bin') {
      return {
        type: 'dlmm',
        confidence: dlmmScore >= 1 ? 'medium' : 'low',
        score: dlmmScore,
        fields: hasDLMMFields
      };
    }

    // CLMM: sqrtPrice + tick is strong signal
    if (hasCLMMFields.sqrtPrice && hasCLMMFields.tick) {
      return {
        type: 'clmm',
        confidence: 'high',
        score: clmmScore,
        fields: hasCLMMFields
      };
    }

    // Label hints for CLMM
    if (labelType.includes('clmm') || labelType.includes('concentrated') ||
      labelType === 'whirlpool' || dex === 'orca' && hasCLMMFields.sqrtPrice) {
      return {
        type: 'clmm',
        confidence: clmmScore >= 1 ? 'medium' : 'low',
        score: clmmScore,
        fields: hasCLMMFields
      };
    }

    // CPMM: has basic reserves
    if (hasCPMMFields.xReserve && hasCPMMFields.yReserve) {
      return {
        type: 'cpmm',
        confidence: 'high',
        score: 2,
        fields: hasCPMMFields
      };
    }

    // Default fallback
    return {
      type: 'cpmm',
      confidence: 'low',
      score: 0,
      fields: {}
    };
  }

  // ====================================
  // 4. SCHEMA VALIDATION PER TYPE
  // ====================================

  /**
   * Required fields schema per pool type
   */
  static REQUIRED_FIELDS = {
    cpmm: [
      { field: 'poolAddress', type: 'address' },
      { field: 'baseMint', type: 'address' },
      { field: 'quoteMint', type: 'address' },
      { field: 'baseDecimals', type: 'number' },
      { field: 'quoteDecimals', type: 'number' },
      { field: 'xReserve', type: 'number', allowZero: false },
      { field: 'yReserve', type: 'number', allowZero: false },
      { field: 'fee', type: 'number', allowZero: true },
    ],

    clmm: [
      { field: 'poolAddress', type: 'address' },
      { field: 'baseMint', type: 'address' },
      { field: 'quoteMint', type: 'address' },
      { field: 'baseDecimals', type: 'number' },
      { field: 'quoteDecimals', type: 'number' },
      // sqrtPrice is DYNAMIC - use reserves as fallback
      { field: 'xReserve', type: 'number', allowZero: false },
      { field: 'yReserve', type: 'number', allowZero: false },
      { field: 'fee', type: 'number', allowZero: true },
    ],

    dlmm: [
      { field: 'poolAddress', type: 'address' },
      { field: 'baseMint', type: 'address' },
      { field: 'quoteMint', type: 'address' },
      { field: 'baseDecimals', type: 'number' },
      { field: 'quoteDecimals', type: 'number' },
      { field: 'liquidityX', type: 'number', allowZero: true },
      { field: 'liquidityY', type: 'number', allowZero: true },
      // NOTE: activeBin is DYNAMIC - should be fetched fresh, so not required here
      { field: 'fee', type: 'number', allowZero: true },
    ]
  };

  /**
   * Optional but recommended fields
   */
  static RECOMMENDED_FIELDS = {
    clmm: ['tick', 'liquidity', 'segments'],
    dlmm: ['binStep', 'bins'],
    cpmm: ['tvl', 'volume24h']
  };

  /**
   * Validate pool against schema for detected type
   */
  validatePool(normalizedPool, detectedType) {
    const errors = [];
    const warnings = [];
    const missing = [];

    const schema = PoolManager.REQUIRED_FIELDS[detectedType] || [];
    const recommended = PoolManager.RECOMMENDED_FIELDS[detectedType] || [];

    // Check required fields
    for (const fieldDef of schema) {
      const value = normalizedPool[fieldDef.field];

      if (value === undefined || value === null) {
        missing.push(fieldDef.field);
        errors.push(`Missing required field: ${fieldDef.field}`);
        continue;
      }

      // Validate field
      const sanitized = this.sanitizeValue(value, {
        type: fieldDef.type,
        allowZero: fieldDef.allowZero,
        allowNegative: fieldDef.allowNegative
      });

      if (!sanitized.valid) {
        errors.push(`Invalid ${fieldDef.field}: ${sanitized.reason}`);
      }
    }

    // Check recommended fields
    for (const field of recommended) {
      if (normalizedPool[field] === undefined) {
        warnings.push(`Missing recommended field: ${field}`);
      }
    }

    // Type-specific validation
    if (detectedType === 'clmm') {
      // CLMM should have sqrtPrice OR reserves as fallback
      if (!normalizedPool.sqrtPrice && (!normalizedPool.xReserve || !normalizedPool.yReserve)) {
        errors.push('CLMM pool missing both sqrtPrice and reserves');
      }
    }

    if (detectedType === 'dlmm') {
      // DLMM should have bins OR at minimum liquidityX/Y
      if (!normalizedPool.bins && (!normalizedPool.liquidityX || !normalizedPool.liquidityY)) {
        errors.push('DLMM pool missing both bins and liquidityX/Y');
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      missing
    };
  }

  // ====================================
  // 5. NORMALIZATION - Main Function
  // ====================================

  /**
   * Normalize a raw pool from any DEX into standardized format
   * This is the MAIN ENTRY POINT
   */
  processPool(rawPool) {
    this.stats.totalProcessed++;

    const result = {
      valid: false,
      pool: null,
      errors: [],
      warnings: [],
      metadata: {
        originalType: this.extractField(rawPool, 'poolType'),
        originalDex: this.extractField(rawPool, 'dex'),
      }
    };

    try {
      // Step 1: Extract and normalize all fields
      const normalized = {
        // Identification
        poolAddress: this.extractField(rawPool, 'poolAddress'),
        dex: this.extractField(rawPool, 'dex'),

        // Tokens
        baseToken: {
          mint: this.extractField(rawPool, 'baseMint'),
          symbol: this.extractField(rawPool, 'baseSymbol') || 'UNKNOWN',
          decimals: this.extractField(rawPool, 'baseDecimals')
        },
        quoteToken: {
          mint: this.extractField(rawPool, 'quoteMint'),
          symbol: this.extractField(rawPool, 'quoteSymbol') || 'UNKNOWN',
          decimals: this.extractField(rawPool, 'quoteDecimals')
        },

        // Shortcuts for decimals
        baseMint: this.extractField(rawPool, 'baseMint'),
        quoteMint: this.extractField(rawPool, 'quoteMint'),
        baseDecimals: this.extractField(rawPool, 'baseDecimals'),
        quoteDecimals: this.extractField(rawPool, 'quoteDecimals'),

        // Fee
        fee: this.extractField(rawPool, 'fee') || 0,

        // Liquidity metrics
        tvl: this.extractField(rawPool, 'tvl'),
        volume24h: this.extractField(rawPool, 'volume24h'),

        // Keep original for debugging
        _original: rawPool
      };

      // Step 2: Detect pool type
      const detection = this.detectPoolType(rawPool);
      normalized.poolType = detection.type;
      normalized.type = detection.type;

      result.metadata.detectedType = detection.type;
      result.metadata.confidence = detection.confidence;
      result.metadata.detectionScore = detection.score;

      // Low confidence warning
      if (detection.confidence === 'low') {
        this.stats.typeDetectionFailures++;
        result.warnings.push(`Low confidence type detection: ${detection.type}`);
      }

      // Step 3: Add type-specific fields
      if (detection.type === 'dlmm') {
        normalized.liquidityX = this.extractField(rawPool, 'liquidityX');
        normalized.liquidityY = this.extractField(rawPool, 'liquidityY');
        normalized.activeBin = this.extractField(rawPool, 'activeBin');
        normalized.binStep = this.extractField(rawPool, 'binStep');
        normalized.bins = this.extractField(rawPool, 'bins');

        // Wrap bins if needed
        if (normalized.bins && !normalized.dlmm) {
          normalized.dlmm = { bins: normalized.bins };
        }

      } else if (detection.type === 'clmm') {
        normalized.sqrtPrice = this.extractField(rawPool, 'sqrtPrice');
        normalized.sqrtPriceCurrent = normalized.sqrtPrice;
        normalized.tick = this.extractField(rawPool, 'tick');
        normalized.tickCurrent = normalized.tick;
        normalized.tickSpacing = this.extractField(rawPool, 'tickSpacing');
        normalized.liquidity = this.extractField(rawPool, 'liquidity');
        normalized.segments = this.extractField(rawPool, 'segments');

        // Also include reserves for fallback
        normalized.xReserve = this.extractField(rawPool, 'xReserve');
        normalized.yReserve = this.extractField(rawPool, 'yReserve');

        // Wrap segments if needed
        if (normalized.segments && !normalized.clmm) {
          normalized.clmm = { segments: normalized.segments };
        }

      } else {
        // CPMM
        normalized.xReserve = this.extractField(rawPool, 'xReserve');
        normalized.yReserve = this.extractField(rawPool, 'yReserve');
      }

      // Step 4: Validate against schema
      const validation = this.validatePool(normalized, detection.type);

      result.errors = validation.errors;
      result.warnings = [...result.warnings, ...validation.warnings];
      result.valid = validation.valid;

      if (!validation.valid) {
        this.stats.invalidPools++;
        this.log('warn', `Invalid pool ${normalized.poolAddress}:`, validation.errors);

        if (this.strict) {
          result.pool = null;
          return result;
        }
      } else {
        this.stats.validPools++;
      }

      // Step 5: Return normalized pool
      result.pool = normalized;
      return result;

    } catch (error) {
      this.stats.invalidPools++;
      result.errors.push(`Normalization error: ${error.message}`);
      this.log('error', `Failed to normalize pool:`, error);
      return result;
    }
  }

  /**
   * Process multiple pools in batch
   */
  processPools(rawPools) {
    const results = {
      valid: [],
      invalid: [],
      warnings: [],
      stats: {}
    };

    for (const rawPool of rawPools) {
      const processed = this.processPool(rawPool);

      if (processed.valid && processed.pool) {
        results.valid.push(processed.pool);
      } else {
        results.invalid.push({
          pool: rawPool,
          errors: processed.errors,
          warnings: processed.warnings
        });
      }

      if (processed.warnings.length > 0) {
        results.warnings.push({
          poolAddress: processed.pool?.poolAddress || 'unknown',
          warnings: processed.warnings
        });
      }
    }

    results.stats = { ...this.stats };

    this.log('info', `Processed ${rawPools.length} pools: ${results.valid.length} valid, ${results.invalid.length} invalid`);

    return results;
  }

  // ====================================
  // 6. INTEGRATION WITH PROCESSOR
  // ====================================

  /**
   * Execute swap through validated pool
   * This ensures processSwap only receives valid, normalized data
   */
  async executeSwap({ pool, dx, processor, opts = {} }) {
    // Validate pool if not already processed
    if (!pool._original) {
      const processed = this.processPool(pool);
      if (!processed.valid) {
        throw new Error(`Invalid pool: ${processed.errors.join('; ')}`);
      }
      pool = processed.pool;
    }

    // Route to processor
    if (!processor || typeof processor.processSwap !== 'function') {
      throw new Error('Processor not provided or missing processSwap function');
    }

    return await processor.processSwap({ pool, dx, opts });
  }

  // ====================================
  // 7. UTILITIES
  // ====================================

  log(level, ...args) {
    const levels = { error: 0, warn: 1, info: 2, debug: 3 };
    if (levels[level] <= levels[this.logLevel]) {
      console[level === 'debug' ? 'log' : level]('[PoolManager]', ...args);
    }
  }

  getStats() {
    return { ...this.stats };
  }

  resetStats() {
    this.stats = {
      totalProcessed: 0,
      validPools: 0,
      invalidPools: 0,
      typeDetectionFailures: 0,
      fieldNormalizationIssues: 0
    };
  }
}

module.exports = PoolManager;

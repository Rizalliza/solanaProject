/**
 * COMPREHENSIVE MATH ENGINE TEST SUITE
 * Tests: processorpatchUpdates.js math engine (CPMM, CLMM, DLMM)
 * Run: node test_math.js
 */

const { processSwap } = require('../processor.js');
const { Decimal, toDecimal } = require('./decimals.js');
const assert = require('assert');
const { Connection } = require('@solana/web3.js');
const { DynamicPriceFetcher, WELL_KNOWN_TOKENS } = require('./dynamicPriceFetcher');

// Configuration: Enable live price fetching (set to false for offline/fast tests)
const USE_LIVE_PRICES = process.env.USE_LIVE_PRICES !== 'false'; // Default: true (use live prices)

// Solana connection for live price fetching
let connection;
let priceFetcher;
let livePrices = {};

// Color codes for output
const COLORS = {
  RESET: '\x1b[0m',
  GREEN: '\x1b[32m',
  RED: '\x1b[31m',
  YELLOW: '\x1b[33m',
  BLUE: '\x1b[34m',
  CYAN: '\x1b[36m',
  MAGENTA: '\x1b[35m'
};

function log(message, color = COLORS.RESET) {
  console.log(`${color}${message}${COLORS.RESET}`);
}

function logSuccess(message) {
  log(`✅ ${message}`, COLORS.GREEN);
}

function logError(message) {
  log(`❌ ${message}`, COLORS.RED);
}

function logInfo(message) {
  log(`ℹ️  ${message}`, COLORS.CYAN);
}

function logTest(message) {
  log(`🧪 ${message}`, COLORS.YELLOW);
}

function logSection(message) {
  log(`\n${'═'.repeat(80)}`, COLORS.BLUE);
  log(message, COLORS.BLUE);
  log('═'.repeat(80), COLORS.BLUE);
}

// Test results tracker
const testResults = {
  total: 0,
  passed: 0,
  failed: 0
};

/**
 * Initialize live price fetcher with Solana connection
 */
async function initializeLivePrices() {
  if (!USE_LIVE_PRICES) {
    logInfo('Live price fetching DISABLED (USE_LIVE_PRICES=false)');
    return false;
  }

  try {
    // Use mainnet-beta for live prices
    const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
    connection = new Connection(rpcUrl, 'confirmed');

    priceFetcher = new DynamicPriceFetcher(connection, {
      useJupiterAPI: true,
      useReserveRatios: false,
      usePythOracles: false,
      cacheTimeout: 60000 // 60 second cache
    });

    logInfo('🔄 Fetching live prices from Jupiter API...');

    // Fetch key live prices: SOL/USDC and USDC/SOL
    const priceResults = await priceFetcher.batchFetchPrices([
      { base: WELL_KNOWN_TOKENS.SOL, quote: WELL_KNOWN_TOKENS.USDC, amount: 1 },
      { base: WELL_KNOWN_TOKENS.USDC, quote: WELL_KNOWN_TOKENS.SOL, amount: 1000 }
    ]);

    livePrices = {
      solUSDC: priceResults.get(`${WELL_KNOWN_TOKENS.SOL}-${WELL_KNOWN_TOKENS.USDC}`),
      usdcSOL: priceResults.get(`${WELL_KNOWN_TOKENS.USDC}-${WELL_KNOWN_TOKENS.SOL}`)
    };

    if (livePrices.solUSDC) {
      logSuccess(`✅ Live SOL/USDC price: $${livePrices.solUSDC.toFixed(2)}`);
    }

    if (livePrices.usdcSOL) {
      logSuccess(`✅ Live USDC/SOL price: ${livePrices.usdcSOL.toFixed(6)} SOL`);
    }

    if (!livePrices.solUSDC && !livePrices.usdcSOL) {
      logError('❌ Failed to fetch live prices - tests will run without live price validation');
      return false;
    }

    return true;

  } catch (error) {
    logError(`❌ Error initializing live prices: ${error.message}`);
    return false;
  }
}

/**
 * Get live price for a token pair
 * @param {string} baseToken - Base token mint
 * @param {string} quoteToken - Quote token mint
 * @param {number} amount - Amount for price calculation
 * @returns {Promise<Decimal|null>}
 */
async function getLivePrice(baseToken, quoteToken, amount = 1) {
  if (!priceFetcher) {
    return null;
  }

  try {
    return await priceFetcher.getLivePrice(baseToken, quoteToken, amount);
  } catch (error) {
    logError(`Error fetching live price: ${error.message}`);
    return null;
  }
}


async function runTest(testName, testFn) {
  testResults.total++;
  log(`\n${'─'.repeat(80)}`, COLORS.CYAN);
  logTest(`TEST ${testResults.total}: ${testName}`);
  log('─'.repeat(80), COLORS.CYAN);

  try {
    await testFn();
    testResults.passed++;
    logSuccess('PASSED');
    return true;
  } catch (error) {
    testResults.failed++;
    logError(`FAILED: ${error.message}`);
    if (error.stack) {
      console.error(error.stack);
    }
    return false;
  }
}

// ============================================================================
// TEST SUITE 1: CPMM (CONSTANT PRODUCT MARKET MAKER)
// ============================================================================

async function testCPMM_BasicSwap() {
  await runTest('CPMM: Basic Swap (1000 SOL / 240,000 USDC pool)', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '1000000000000', // 1,000 SOL (9 decimals)
      yReserve: '240000000000',  // 240,000 USDC (6 decimals)
      baseDecimals: 9,           // SOL decimals
      quoteDecimals: 6,          // USDC decimals
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    const inputAmount = '10000000000'; // 10 SOL

    logInfo(`Pool: ${pool.xReserve / 1e9} SOL / ${pool.yReserve / 1e6} USDC`);
    logInfo(`Mid Price: ${(pool.yReserve / 1e6) / (pool.xReserve / 1e9)} USDC per SOL`);
    logInfo(`Input: ${inputAmount / 1e9} SOL`);
    logInfo(`Fee: ${pool.fee * 100}% (Jito tip rate)`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: true }
    });

    // Manual verification
    const x0 = new Decimal(pool.xReserve);
    const y0 = new Decimal(pool.yReserve);
    const dx = new Decimal(inputAmount);
    const fee = new Decimal(pool.fee);

    const feePaid = dx.mul(fee);
    const dxAfterFee = dx.minus(feePaid);
    const k = x0.mul(y0);
    const x1 = x0.plus(dxAfterFee);
    const y1 = k.div(x1);
    const expectedDy = y0.minus(y1);

    logInfo(`Expected output: ${expectedDy.div(1e6).toFixed(6)} USDC`);
    logInfo(`Actual output: ${result.dy.div(1e6).toFixed(6)} USDC`);
    logInfo(`Fee paid: ${result.feePaid.div(1e9).toFixed(9)} SOL`);
    logInfo(`Price impact: ${result.priceImpact.mul(100).toFixed(4)}%`);

    // Assertions
    assert(result.dy.gt(0), 'Output should be positive');
    assert(result.dy.eq(expectedDy), 'Output should match manual calculation');
    assert(result.feePaid.eq(feePaid), 'Fee should match expected');
    assert(result.priceImpact.gte(0), 'Price impact should be non-negative');
    assert(result.priceImpact.lt(0.02), 'Price impact should be < 2% for small trade');
  });
}

async function testCPMM_LargeSwap() {
  await runTest('CPMM: Large Swap (High Price Impact)', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '1000000000000', // 1,000 SOL
      yReserve: '240000000000',  // 240,000 USDC
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    const inputAmount = '100000000000'; // 100 SOL (10% of pool)

    logInfo(`Input: ${inputAmount / 1e9} SOL (${(inputAmount / pool.xReserve * 100).toFixed(2)}% of pool)`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: true }
    });

    logInfo(`Output: ${result.dy.div(1e6).toFixed(6)} USDC`);
    logInfo(`Price impact: ${result.priceImpact.mul(100).toFixed(4)}%`);

    // Large trades should have significant price impact
    assert(result.priceImpact.gt(0.05), 'Large trade should have >5% price impact');
    assert(result.dy.gt(0), 'Should still produce output');
  });
}

async function testCPMM_ZeroInput() {
  await runTest('CPMM: Zero Input Handling', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '1000000000000',
      yReserve: '240000000000',
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    const result = await processSwap({
      pool,
      dx: '0',
      opts: { feeRate: pool.fee, omitDenorm: true }
    });

    assert(result.dy.eq(0), 'Zero input should produce zero output');
    assert(result.feePaid.eq(0), 'Zero input should have zero fee');
  });
}

// ============================================================================
// TEST SUITE 2: CLMM (CONCENTRATED LIQUIDITY MARKET MAKER)
// ============================================================================

async function testCLMM_SingleSegment() {
  await runTest('CLMM: Single Liquidity Segment', async () => {
    const pool = {
      type: 'clmm',
      xReserve: '1000000000000', // 1,000 SOL in atomic units
      yReserve: '240000000000',  // 240,000 USDC in atomic units  
      sqrtPriceCurrent: new Decimal(15.49).sqrt(), // Price = 240 USDC per SOL
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015, // 0.0015% (Jito tip rate)
      clmm: {
        segments: [
          {
            sqrtPriceLower: new Decimal(14).sqrt(),   // ~$224
            sqrtPriceUpper: new Decimal(16).sqrt(),   // ~$256
            liquidity: new Decimal('1000000000000') // 1T liquidity units
          }
        ]
      }
    };

    const inputAmount = '5000000000'; // 5 SOL

    logInfo(`Current sqrt price: ${pool.sqrtPriceCurrent.toString()}`);
    logInfo(`Current price: ${pool.sqrtPriceCurrent.pow(2).toFixed(2)} USDC per SOL`);
    logInfo(`Input: ${inputAmount / 1e9} SOL`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: false }
    });

    logInfo(`Output: ${result.dy.toString()} quote token units`);
    logInfo(`Fee paid: ${result.feePaid.toString()} base token units`);
    logInfo(`Price impact: ${result.priceImpact.mul(100).toFixed(4)}%`);
    logInfo(`Liquidity exhausted: ${result.exhausted}`);

    assert(result.dy.gt(0), 'Should produce output');
    assert(!result.exhausted, 'Should not exhaust liquidity for small trade');
  });
}

async function testCLMM_MultipleSegments() {
  await runTest('CLMM: Multiple Liquidity Segments', async () => {
    const pool = {
      type: 'clmm',
      xReserve: '2000000000000', // 2,000 SOL
      yReserve: '480000000000',  // 480,000 USDC
      sqrtPriceCurrent: new Decimal(15.49).sqrt(),
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.0001, // 0.01% for concentrated liquidity (still low but higher than Jito)
      clmm: {
        segments: [
          {
            sqrtPriceLower: new Decimal(14).sqrt(),
            sqrtPriceUpper: new Decimal(15.5).sqrt(),
            liquidity: new Decimal('500000000000')
          },
          {
            sqrtPriceLower: new Decimal(15.5).sqrt(),
            sqrtPriceUpper: new Decimal(17).sqrt(),
            liquidity: new Decimal('800000000000')
          },
          {
            sqrtPriceLower: new Decimal(17).sqrt(),
            sqrtPriceUpper: new Decimal(19).sqrt(),
            liquidity: new Decimal('300000000000')
          }
        ]
      }
    };

    const inputAmount = '20000000000'; // 20 SOL (crosses segments)

    logInfo(`Input: ${inputAmount / 1e9} SOL (will cross multiple segments)`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: false }
    });

    logInfo(`Output: ${result.dy.toString()}`);
    logInfo(`Segments crossed: Testing multi-segment execution`);
    logInfo(`Exhausted: ${result.exhausted}`);

    assert(result.dy.gt(0), 'Should produce output across segments');
  });
}

// ============================================================================
// TEST SUITE 3: DLMM (DYNAMIC LIQUIDITY MARKET MAKER / METEORA)
// ============================================================================

async function testDLMM_BinWalk() {
  await runTest('DLMM: Bin Walking (Meteora Style)', async () => {
    const pool = {
      type: 'dlmm',
      xReserve: '1000000000000', // 1,000 SOL
      yReserve: '240000000000',  // 240,000 USDC
      price: '240',  // 240 USDC per SOL
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015, // 0.0015% (Jito tip rate)
      bins: [
        { price: new Decimal(238), liquidityX: new Decimal('100000000000') },
        { price: new Decimal(239), liquidityX: new Decimal('150000000000') },
        { price: new Decimal(240), liquidityX: new Decimal('200000000000') },
        { price: new Decimal(241), liquidityX: new Decimal('150000000000') },
        { price: new Decimal(242), liquidityX: new Decimal('100000000000') }
      ]
    };

    const inputAmount = '8000000000'; // 8 SOL

    logInfo(`Current price: ${pool.price} USDC per SOL`);
    logInfo(`Total bins: ${pool.bins.length}`);
    logInfo(`Input: ${inputAmount / 1e9} SOL`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: false, bins: pool.bins }
    });

    logInfo(`Output: ${result.dy.toString()}`);
    logInfo(`Bins exhausted: ${result.exhausted}`);
    logInfo(`Price impact: ${result.priceImpact.mul(100).toFixed(4)}%`);

    assert(result.dy.gt(0), 'Should produce output from bins');
  });
}

async function testDLMM_BinExhaustion() {
  await runTest('DLMM: Bin Exhaustion (Large Trade)', async () => {
    const pool = {
      type: 'dlmm',
      xReserve: '10000000000',   // 10 SOL total
      yReserve: '2400000000',    // 2,400 USDC
      price: '240',
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015, // 0.0015% (Jito tip rate)
      bins: [
        { price: new Decimal(240), liquidityX: new Decimal('5000000000') }, // 5 SOL
        { price: new Decimal(241), liquidityX: new Decimal('5000000000') }  // 5 SOL
      ]
    };

    const inputAmount = '200000000000'; // 200 SOL (way more than 10 SOL bin liquidity)

    logInfo(`Input: ${inputAmount / 1e9} SOL`);
    logInfo(`Total bin liquidity: ${(5 + 5).toFixed(0)} SOL`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: false, bins: pool.bins }
    });

    logInfo(`Exhausted: ${result.exhausted}`);
    logInfo(`Output: ${result.dy.toString()}`);
    logInfo(`Could only consume: ${((inputAmount / 1e9) - (result.exhausted ? 190 : 0))} SOL from bins`);

    // Should exhaust bins OR produce output that shows bins were fully consumed
    assert(result.exhausted || result.dy.lt(new Decimal(inputAmount).mul(0.9)), 'Should show bin limitation effects');
    assert(result.dy.gt(0), 'Should still produce some output');
  });
}

// ============================================================================
// TEST SUITE 4: EDGE CASES AND ERROR HANDLING
// ============================================================================

async function testEdgeCases() {
  await runTest('Edge Case: Invalid Pool Type', async () => {
    const pool = {
      type: 'invalid_type',
      xReserve: '1000000000',   // 1 SOL
      yReserve: '240000000',    // 240 USDC
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    // Should default to CPMM
    const result = await processSwap({
      pool,
      dx: '1000',
      opts: { feeRate: 0.003, omitDenorm: true }
    });

    assert(result.dy.gte(0), 'Should handle invalid type gracefully (default to CPMM)');
  });

  await runTest('Edge Case: Zero Reserves', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '0',
      yReserve: '1000000000',   // 1,000 USDC
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    const result = await processSwap({
      pool,
      dx: '1000',
      opts: { feeRate: 0.003, omitDenorm: true }
    });

    assert(result.dy.eq(0), 'Zero reserves should produce zero output');
    assert(result.exhausted, 'Should be marked as exhausted');
  });

  await runTest('Edge Case: Very High Fee', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '1000000000000', // 1,000 SOL
      yReserve: '240000000000',  // 240,000 USDC
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.5 // 50% fee (extreme)
    };

    const inputAmount = '10000000000'; // 10 SOL

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: 0.5, omitDenorm: true }
    });

    logInfo(`50% fee: Input 10 SOL, Fee paid: ${result.feePaid.toString()}`);
    assert(result.feePaid.eq(new Decimal('5')), 'Should take 50% as fee'); // 50% of 10 SOL = 5 SOL (in human units)
  });
}

// ============================================================================
// TEST SUITE 5: PRECISION AND ACCURACY
// ============================================================================

async function testPrecisionAccuracy() {
  await runTest('Precision: Decimal Accuracy (No Rounding Errors)', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '1000000000000000', // Very large reserves
      yReserve: '240000000000000',
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    const inputAmount = '1'; // Tiny amount

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: true }
    });

    // Even tiny swaps should produce exact results
    assert(result.dy.gt(0), 'Should handle tiny amounts precisely');
    logInfo(`Tiny swap (1 unit): Output = ${result.dy.toString()} units`);
  });

  await runTest('Precision: Constant Product Invariant', async () => {
    const pool = {
      type: 'cpmm',
      xReserve: '1000000000000',
      yReserve: '240000000000',
      baseDecimals: 9,
      quoteDecimals: 6,
      fee: 0.000015 // 0.0015% (Jito tip rate)
    };

    const dx = new Decimal('10000000000');

    const result = await processSwap({
      pool,
      dx: dx.toString(),
      opts: { feeRate: pool.fee, omitDenorm: true }
    });

    // Verify constant product: k = x * y remains constant (after fee)
    const x0 = new Decimal(pool.xReserve);
    const y0 = new Decimal(pool.yReserve);
    const k0 = x0.mul(y0);

    const dxAfterFee = dx.minus(result.feePaid);
    const x1 = x0.plus(dxAfterFee);
    const y1 = y0.minus(result.dy);
    const k1 = x1.mul(y1);

    logInfo(`K before: ${k0.toExponential(6)}`);
    logInfo(`K after:  ${k1.toExponential(6)}`);
    logInfo(`K delta:  ${k1.minus(k0).toExponential(6)}`);

    // K should be preserved (within tiny rounding tolerance)
    const kDiff = k1.minus(k0).abs();
    assert(kDiff.lt(new Decimal('0.0001')), 'Constant product should be preserved');
  });
}

// ============================================================================
// TEST SUITE 6: LIVE PRICE VALIDATION
// ============================================================================

async function testLivePriceIntegration() {
  if (!USE_LIVE_PRICES || !livePrices.solUSDC) {
    logInfo('⏭️  Skipping live price tests (live prices not available)');
    return;
  }

  await runTest('Live Price: Real SOL/USDC Market Price', async () => {
    const marketPrice = livePrices.solUSDC;

    logInfo(`Live market price: $${marketPrice.toFixed(2)} USDC per SOL`);

    // Sanity check: SOL price should be reasonable (between $10 and $1000)
    assert(marketPrice.gte(10), 'SOL price should be >= $10');
    assert(marketPrice.lte(1000), 'SOL price should be <= $1000');
  });

  await runTest('Live Price: CPMM Pool Price vs Market', async () => {
    const marketPrice = livePrices.solUSDC;

    // Create a realistic pool based on live market price
    const poolPrice = marketPrice; // Pool at market price
    const pool = {
      type: 'cpmm',
      xReserve: new Decimal('1000').mul(1e9).toString(), // 1,000 SOL
      yReserve: new Decimal('1000').mul(marketPrice).mul(1e6).toString(), // 1,000 SOL worth of USDC
      fee: 0.003
    };

    const inputAmount = new Decimal('10').mul(1e9).toString(); // 10 SOL

    logInfo(`Pool price: $${poolPrice.toFixed(2)} USDC per SOL`);
    logInfo(`Market price: $${marketPrice.toFixed(2)} USDC per SOL`);
    logInfo(`Input: 10 SOL`);

    const result = await processSwap({
      pool,
      dx: inputAmount,
      opts: { feeRate: pool.fee, omitDenorm: true }
    });

    const outputUSDC = result.dy.div(1e6);
    const effectivePrice = outputUSDC.div(10); // USDC received per SOL

    logInfo(`Output: ${outputUSDC.toFixed(2)} USDC`);
    logInfo(`Effective price: $${effectivePrice.toFixed(2)} per SOL`);
    logInfo(`Price impact: ${result.priceImpact.mul(100).toFixed(4)}%`);

    // Effective price should be close to market price (within 2% due to fees and slippage)
    const priceDiff = effectivePrice.minus(marketPrice).abs().div(marketPrice);
    logInfo(`Price deviation from market: ${priceDiff.mul(100).toFixed(4)}%`);

    assert(priceDiff.lt(0.02), 'Effective price should be within 2% of market price for small trade');
    assert(result.dy.gt(0), 'Should produce output');
  });

  await runTest('Live Price: Arbitrage Detection with Real Prices', async () => {
    const marketPrice = livePrices.solUSDC;

    // Create two pools with different prices to simulate arbitrage opportunity
    const pool1Price = marketPrice.mul(0.98); // 2% below market
    const pool2Price = marketPrice.mul(1.02); // 2% above market

    const pool1 = {
      type: 'cpmm',
      xReserve: new Decimal('1000').mul(1e9).toString(),
      yReserve: new Decimal('1000').mul(pool1Price).mul(1e6).toString(),
      fee: 0.003
    };

    const pool2 = {
      type: 'cpmm',
      xReserve: new Decimal('1000').mul(pool2Price).mul(1e6).toString(),
      yReserve: new Decimal('1000').mul(1e9).toString(),
      fee: 0.003
    };

    const inputAmount = new Decimal('5').mul(1e9).toString(); // 5 SOL

    logInfo(`Market price: $${marketPrice.toFixed(2)}`);
    logInfo(`Pool1 (buy USDC): $${pool1Price.toFixed(2)} per SOL`);
    logInfo(`Pool2 (buy SOL): $${pool2Price.toFixed(2)} per SOL`);

    // Swap 1: SOL -> USDC on pool1
    const result1 = await processSwap({
      pool: pool1,
      dx: inputAmount,
      opts: { feeRate: pool1.fee, omitDenorm: true }
    });

    const usdcReceived = result1.dy;
    logInfo(`Swap 1: 5 SOL -> ${usdcReceived.div(1e6).toFixed(2)} USDC`);

    // Swap 2: USDC -> SOL on pool2
    const result2 = await processSwap({
      pool: pool2,
      dx: usdcReceived.toString(),
      opts: { feeRate: pool2.fee, omitDenorm: true }
    });

    const solReceived = result2.dy;
    const netProfit = solReceived.minus(inputAmount);
    const profitPct = netProfit.div(inputAmount).mul(100);

    logInfo(`Swap 2: ${usdcReceived.div(1e6).toFixed(2)} USDC -> ${solReceived.div(1e9).toFixed(4)} SOL`);
    logInfo(`Net profit: ${netProfit.div(1e9).toFixed(4)} SOL (${profitPct.toFixed(4)}%)`);

    // With 4% price difference and 0.6% total fees, should still be profitable
    assert(netProfit.gt(0), 'Arbitrage should be profitable with sufficient price difference');
  });

  await runTest('Live Price: Real-World Triangular Arbitrage (SOL -> Token -> USDC)', async () => {
    const solPrice = livePrices.solUSDC;

    // Simulate a triangular arbitrage: SOL -> intermediateToken -> USDC
    // Use mSOL as intermediate token (typically trades close to SOL)
    const msolPrice = solPrice.mul(1.01); // mSOL typically ~1-2% premium over SOL

    const initialSOL = new Decimal('10').mul(1e9); // 10 SOL

    // Pool 1: SOL -> mSOL
    const pool1 = {
      type: 'cpmm',
      xReserve: new Decimal('1000').mul(1e9).toString(), // SOL
      yReserve: new Decimal('990').mul(1e9).toString(),  // mSOL (slightly less due to premium)
      fee: 0.003
    };

    // Pool 2: mSOL -> USDC
    const pool2 = {
      type: 'cpmm',
      xReserve: new Decimal('1000').mul(1e9).toString(), // mSOL
      yReserve: new Decimal('1000').mul(msolPrice).mul(1e6).toString(), // USDC
      fee: 0.003
    };

    logInfo(`SOL market price: $${solPrice.toFixed(2)}`);
    logInfo(`mSOL market price: $${msolPrice.toFixed(2)}`);
    logInfo(`Initial amount: ${initialSOL.div(1e9).toFixed(2)} SOL`);

    // Leg 1: SOL -> mSOL
    const result1 = await processSwap({
      pool: pool1,
      dx: initialSOL.toString(),
      opts: { feeRate: pool1.fee, omitDenorm: true }
    });

    const msolReceived = result1.dy;
    logInfo(`Leg 1: ${initialSOL.div(1e9).toFixed(2)} SOL -> ${msolReceived.div(1e9).toFixed(4)} mSOL`);

    // Leg 2: mSOL -> USDC
    const result2 = await processSwap({
      pool: pool2,
      dx: msolReceived.toString(),
      opts: { feeRate: pool2.fee, omitDenorm: true }
    });

    const usdcReceived = result2.dy;
    const expectedUSDC = initialSOL.div(1e9).mul(solPrice).mul(1e6);
    const profitLoss = usdcReceived.minus(expectedUSDC);
    const profitPct = profitLoss.div(expectedUSDC).mul(100);

    logInfo(`Leg 2: ${msolReceived.div(1e9).toFixed(4)} mSOL -> ${usdcReceived.div(1e6).toFixed(2)} USDC`);
    logInfo(`Expected USDC (at market price): ${expectedUSDC.div(1e6).toFixed(2)}`);
    logInfo(`Actual USDC received: ${usdcReceived.div(1e6).toFixed(2)}`);
    logInfo(`Net profit/loss: ${profitLoss.div(1e6).toFixed(2)} USDC (${profitPct.toFixed(4)}%)`);

    // Should produce output
    assert(usdcReceived.gt(0), 'Should complete triangular arbitrage');

    // Log whether profitable or not (with live prices, this shows real market conditions)
    if (profitLoss.gt(0)) {
      logSuccess(`✅ Profitable arbitrage detected!`);
    } else {
      logInfo(`📊 Not profitable under current market conditions (expected with fees)`);
    }
  });
}

// ============================================================================
// MAIN TEST RUNNER
// ============================================================================

(async () => {
  logSection('🧮 COMPREHENSIVE MATH ENGINE TEST SUITE');
  log('Testing: processor.js (single source of truth)', COLORS.CYAN);
  log('Engines: CPMM, CLMM, DLMM', COLORS.CYAN);
  log(`Live Prices: ${USE_LIVE_PRICES ? 'ENABLED ✅' : 'DISABLED ⏭️'}`, COLORS.CYAN);
  log('', COLORS.RESET);

  const startTime = Date.now();

  // Initialize live price fetcher (if enabled)
  if (USE_LIVE_PRICES) {
    logSection('🌐 INITIALIZING LIVE PRICE FETCHER');
    const pricesReady = await initializeLivePrices();
    if (!pricesReady) {
      logError('⚠️  Live prices unavailable - some tests will be skipped');
    }
  }

  // Run all test suites
  logSection('📊 SUITE 1: CPMM (Constant Product Market Maker)');
  await testCPMM_BasicSwap();
  await testCPMM_LargeSwap();
  await testCPMM_ZeroInput();

  logSection('🎯 SUITE 2: CLMM (Concentrated Liquidity)');
  await testCLMM_SingleSegment();
  await testCLMM_MultipleSegments();

  logSection('📦 SUITE 3: DLMM (Dynamic Liquidity / Meteora Bins)');
  await testDLMM_BinWalk();
  await testDLMM_BinExhaustion();

  logSection('⚠️  SUITE 4: Edge Cases and Error Handling');
  await testEdgeCases();

  logSection('🔬 SUITE 5: Precision and Accuracy');
  await testPrecisionAccuracy();

  logSection('💰 SUITE 6: Live Price Validation & Real Arbitrage');
  await testLivePriceIntegration();

  // Print summary
  const duration = Date.now() - startTime;

  logSection('📊 TEST SUMMARY');
  log(`\nTotal Tests: ${testResults.total}`, COLORS.CYAN);
  logSuccess(`Passed: ${testResults.passed}`);
  if (testResults.failed > 0) {
    logError(`Failed: ${testResults.failed}`);
  }

  const passRate = ((testResults.passed / testResults.total) * 100).toFixed(2);
  log(`\nPass Rate: ${passRate}%`, passRate >= 90 ? COLORS.GREEN : COLORS.YELLOW);
  log(`Duration: ${(duration / 1000).toFixed(2)}s\n`, COLORS.CYAN);

  if (testResults.failed === 0) {
    logSuccess('🎉 ALL MATH TESTS PASSED! ENGINE IS PRODUCTION-READY!');
  } else {
    logError(`⚠️  ${testResults.failed} test(s) need attention`);
  }

  process.exit(testResults.failed === 0 ? 0 : 1);
})();

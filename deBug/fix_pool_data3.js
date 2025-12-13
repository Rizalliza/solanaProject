#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

function fixPoolData(inputFile, outputFile = null) {
  if (!outputFile) {
    outputFile = inputFile.replace('.json', '_fixed.json');
  }

  console.log(`📂 Loading pools from: ${inputFile}`);
  
  let data;
  try {
    data = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
  } catch (err) {
    console.error(`❌ Error loading file: ${err.message}`);
    process.exit(1);
  }

  let pools;
  if (Array.isArray(data)) {
    pools = data;
  } else if (data.pools && Array.isArray(data.pools)) {
    pools = data.pools;
  } else {
    console.error('❌ Invalid data format');
    process.exit(1);
  }

  console.log(`✅ Loaded ${pools.length} pools`);

  let fixed = 0;
  let alreadyHad = 0;

  for (const pool of pools) {
    let needsUpdate = false;

    // Add liquidityX if missing (for all DEXs)
    if (!pool.liquidityX && pool.raw) {
      if (pool.raw.reserve_x_amount !== undefined) {
        pool.liquidityX = pool.raw.reserve_x_amount;
        needsUpdate = true;
      } else if (pool.raw.xReserve !== undefined) {
        pool.liquidityX = pool.raw.xReserve;
        needsUpdate = true;
      } else if (pool.liquidity && pool.liquidity.base !== undefined) {
        pool.liquidityX = pool.liquidity.base;
        needsUpdate = true;
      }
    }

    // Add liquidityY if missing (for all DEXs)
    if (!pool.liquidityY && pool.raw) {
      if (pool.raw.reserve_y_amount !== undefined) {
        pool.liquidityY = pool.raw.reserve_y_amount;
        needsUpdate = true;
      } else if (pool.raw.yReserve !== undefined) {
        pool.liquidityY = pool.raw.yReserve;
        needsUpdate = true;
      } else if (pool.liquidity && pool.liquidity.quote !== undefined) {
        pool.liquidityY = pool.liquidity.quote;
        needsUpdate = true;
      }
    }

    // Also add xReserve/yReserve for compatibility (mainly for Raydium)
    if (!pool.xReserve && pool.liquidityX !== undefined) {
      pool.xReserve = pool.liquidityX;
      needsUpdate = true;
    }

    if (!pool.yReserve && pool.liquidityY !== undefined) {
      pool.yReserve = pool.liquidityY;
      needsUpdate = true;
    }

    if (needsUpdate) {
      fixed++;
    } else if (pool.liquidityX !== undefined && pool.liquidityY !== undefined) {
      alreadyHad++;
    }
  }

  console.log(`🔧 Fixed ${fixed} pools`);
  console.log(`✅ ${alreadyHad} pools already had required fields`);
  console.log(`📝 Writing to: ${outputFile}`);

  try {
    fs.writeFileSync(outputFile, JSON.stringify(pools, null, 2));
    console.log(`✅ Successfully wrote ${pools.length} pools to ${outputFile}`);
  } catch (err) {
    console.error(`❌ Error writing file: ${err.message}`);
    process.exit(1);
  }

  return { pools, fixed, alreadyHad };
}

// CLI usage
if (require.main === module) {
  const inputFile = process.argv[2];
  const outputFile = process.argv[3];

  if (!inputFile) {
    console.error('Usage: node fix_pool_data3.js <input_file> [output_file]');
    console.error('Example: node fix_pool_data3.js pools.json pools_fixed.json');
    process.exit(1);
  }

  if (!fs.existsSync(inputFile)) {
    console.error(`❌ Input file not found: ${inputFile}`);
    process.exit(1);
  }

  fixPoolData(inputFile, outputFile);
}

module.exports = { fixPoolData };

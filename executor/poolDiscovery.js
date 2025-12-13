// poolDiscovery.js
// Discovers pools for token pairs using getProgramAccounts
// NO MOCKS - Scans real on-chain program accounts

'use strict';

const { PublicKey } = require('@solana/web3.js');
const loaderSDK = require('../utils/loaderSDK.js');
const config = require('../44/config.js');

// Program IDs
const RAYDIUM_CPMM_PROGRAM = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C');
const RAYDIUM_CLMM_PROGRAM = new PublicKey('CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK');
const ORCA_WHIRLPOOL_PROGRAM = new PublicKey('whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc');
const METEORA_DLMM_PROGRAM = new PublicKey('LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo');

/**
 * Discover Raydium CPMM pools for a token pair
 * @param {Connection} connection 
 * @param {string} tokenA - Mint address
 * @param {string} tokenB - Mint address
 * @returns {Promise<Array>} Pool addresses
 */
async function discoverRaydiumCPMM(connection, tokenA, tokenB) {
  const pools = [];

  try {
    // Raydium CPMM stores mint addresses at specific offsets
    // We can filter by memcmp to find pools with our tokens
    const filters = [
      {
        dataSize: 752 // Raydium CPMM pool account size
      }
    ];

    const accounts = await connection.getProgramAccounts(RAYDIUM_CPMM_PROGRAM, {
      filters,
      commitment: config?.rpc?.commitment ?? 'confirmed'
    });

    console.log(`Found ${accounts.length} Raydium CPMM pools (scanning for ${tokenA}/${tokenB})`);

    // Parse each account to check if it matches our pair
    for (const { pubkey, account } of accounts) {
      try {
        // Extract mints from pool data (offsets vary by layout)
        // Simplified: check if data contains both token mints
        const dataStr = account.data.toString('hex');
        const tokenAStripped = tokenA.replace(/^0x/, '');
        const tokenBStripped = tokenB.replace(/^0x/, '');

        if (dataStr.includes(tokenAStripped) && dataStr.includes(tokenBStripped)) {
          pools.push(pubkey.toBase58());
        }
      } catch (e) {
        // Skip parse errors
      }
    }

  } catch (error) {
    console.warn(`Raydium CPMM discovery error: ${error.message}`);
  }

  return pools;
}

/**
 * Discover Raydium CLMM pools for a token pair
 * @param {Connection} connection 
 * @param {string} tokenA 
 * @param {string} tokenB 
 * @returns {Promise<Array>} Pool addresses
 */
async function discoverRaydiumCLMM(connection, tokenA, tokenB) {
  const pools = [];

  try {
    const accounts = await connection.getProgramAccounts(RAYDIUM_CLMM_PROGRAM, {
      commitment: config?.rpc?.commitment ?? 'confirmed'
    });

    console.log(`Found ${accounts.length} Raydium CLMM pools (scanning for ${tokenA}/${tokenB})`);

    for (const { pubkey, account } of accounts) {
      try {
        const dataStr = account.data.toString('hex');
        const tokenAStripped = tokenA.replace(/^0x/, '');
        const tokenBStripped = tokenB.replace(/^0x/, '');

        if (dataStr.includes(tokenAStripped) && dataStr.includes(tokenBStripped)) {
          pools.push(pubkey.toBase58());
        }
      } catch (e) {
        // Skip
      }
    }

  } catch (error) {
    console.warn(`Raydium CLMM discovery error: ${error.message}`);
  }

  return pools;
}

/**
 * Discover Orca Whirlpool pools for a token pair
 * @param {Connection} connection 
 * @param {string} tokenA 
 * @param {string} tokenB 
 * @returns {Promise<Array>} Pool addresses
 */
async function discoverOrcaWhirlpool(connection, tokenA, tokenB) {
  const pools = [];

  try {
    const accounts = await connection.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
      commitment: config?.rpc?.commitment ?? 'confirmed'
    });

    console.log(`Found ${accounts.length} Orca Whirlpool pools (scanning for ${tokenA}/${tokenB})`);

    for (const { pubkey, account } of accounts) {
      try {
        const dataStr = account.data.toString('hex');
        const tokenAStripped = tokenA.replace(/^0x/, '');
        const tokenBStripped = tokenB.replace(/^0x/, '');

        if (dataStr.includes(tokenAStripped) && dataStr.includes(tokenBStripped)) {
          pools.push(pubkey.toBase58());
        }
      } catch (e) {
        // Skip
      }
    }

  } catch (error) {
    console.warn(`Orca Whirlpool discovery error: ${error.message}`);
  }

  return pools;
}

/**
 * Discover Meteora DLMM pools for a token pair
 * @param {Connection} connection 
 * @param {string} tokenA 
 * @param {string} tokenB 
 * @returns {Promise<Array>} Pool addresses
 */
async function discoverMeteoraDLMM(connection, tokenA, tokenB) {
  const pools = [];

  try {
    const accounts = await connection.getProgramAccounts(METEORA_DLMM_PROGRAM, {
      commitment: config?.rpc?.commitment ?? 'confirmed'
    });

    console.log(`Found ${accounts.length} Meteora DLMM pools (scanning for ${tokenA}/${tokenB})`);

    for (const { pubkey, account } of accounts) {
      try {
        const dataStr = account.data.toString('hex');
        const tokenAStripped = tokenA.replace(/^0x/, '');
        const tokenBStripped = tokenB.replace(/^0x/, '');

        if (dataStr.includes(tokenAStripped) && dataStr.includes(tokenBStripped)) {
          pools.push(pubkey.toBase58());
        }
      } catch (e) {
        // Skip
      }
    }

  } catch (error) {
    console.warn(`Meteora DLMM discovery error: ${error.message}`);
  }

  return pools;
}

/**
 * Discover all pools for a token pair across all DEXes
 * @param {Connection} connection 
 * @param {string} tokenA - Mint address
 * @param {string} tokenB - Mint address
 * @param {Object} options - { raydium: bool, orca: bool, meteora: bool }
 * @returns {Promise<Object>} { raydiumCPMM: [], raydiumCLMM: [], orcaWhirlpool: [], meteoraDLMM: [] }
 */
async function discoverAllPools(connection, tokenA, tokenB, options = {}) {
  const {
    raydium = config?.dexes?.raydium?.enabled ?? true,
    orca = config?.dexes?.orca?.enabled ?? true,
    meteora = config?.dexes?.meteora?.enabled ?? true
  } = options;

  const results = {
    raydiumCPMM: [],
    raydiumCLMM: [],
    orcaWhirlpool: [],
    meteoraDLMM: []
  };

  console.log(`\nDiscovering pools for ${tokenA} / ${tokenB}...`);

  const promises = [];

  if (raydium) {
    if (config?.dexes?.raydium?.cpmm ?? true) {
      promises.push(
        discoverRaydiumCPMM(connection, tokenA, tokenB)
          .then(pools => { results.raydiumCPMM = pools; })
      );
    }
    if (config?.dexes?.raydium?.clmm ?? true) {
      promises.push(
        discoverRaydiumCLMM(connection, tokenA, tokenB)
          .then(pools => { results.raydiumCLMM = pools; })
      );
    }
  }

  if (orca && (config?.dexes?.orca?.whirlpool ?? true)) {
    promises.push(
      discoverOrcaWhirlpool(connection, tokenA, tokenB)
        .then(pools => { results.orcaWhirlpool = pools; })
    );
  }

  if (meteora && (config?.dexes?.meteora?.dlmm ?? true)) {
    promises.push(
      discoverMeteoraDLMM(connection, tokenA, tokenB)
        .then(pools => { results.meteoraDLMM = pools; })
    );
  }

  await Promise.all(promises);

  const totalPools =
    results.raydiumCPMM.length +
    results.raydiumCLMM.length +
    results.orcaWhirlpool.length +
    results.meteoraDLMM.length;

  console.log(`\nDiscovery complete: Found ${totalPools} total pools`);
  console.log(`  - Raydium CPMM: ${results.raydiumCPMM.length}`);
  console.log(`  - Raydium CLMM: ${results.raydiumCLMM.length}`);
  console.log(`  - Orca Whirlpool: ${results.orcaWhirlpool.length}`);
  console.log(`  - Meteora DLMM: ${results.meteoraDLMM.length}`);

  return results;
}

/**
 * Get all unique pool addresses from discovery results
 * @param {Object} discoveryResults 
 * @returns {Array<string>} All pool addresses
 */
function getAllPoolAddresses(discoveryResults) {
  return [
    ...discoveryResults.raydiumCPMM,
    ...discoveryResults.raydiumCLMM,
    ...discoveryResults.orcaWhirlpool,
    ...discoveryResults.meteoraDLMM
  ];
}

/**
 * Common token mints for easy reference
 */
const KNOWN_TOKENS = {
  SOL: 'So11111111111111111111111111111111111111112',
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  RAY: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
};

module.exports = {
  discoverAllPools,
  getAllPoolAddresses,
  discoverRaydiumCPMM,
  discoverRaydiumCLMM,
  discoverOrcaWhirlpool,
  discoverMeteoraDLMM,
  KNOWN_TOKENS
};
if (require.main === module) {

  // Example usage
  (async () => {
    const connection = loaderSDK.getConnection();
    const tokenA = KNOWN_TOKENS.SOL;
    const tokenB = KNOWN_TOKENS.USDC;

    const discoveryResults = await discoverAllPools(connection, tokenA, tokenB);
    console.log('Discovered Pools:', discoveryResults);
  })();
}
/*
Compare this snippet from bot/poolDiscovery.js:
*/
//  node bot/poolDiscovery.js
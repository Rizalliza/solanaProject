import { ArbitrageBot } from './bot';
import { loadConfig, validateConfig } from './utils/config';
import { createConnection, loadKeypair, Logger } from './utils/helpers';

async function main() {
  // Load configuration
  const config = loadConfig();
  
  Logger.info('📋 Configuration loaded');
  Logger.info(`   RPC Endpoint: ${config.rpcEndpoint}`);
  Logger.info(`   Min Profit: ${config.minProfitPercentage}%`);
  Logger.info(`   Max Trade Size: ${config.maxTradeSizeSOL} SOL`);
  Logger.info(`   Slippage: ${config.slippageTolerance}%`);
  Logger.info(`   Check Interval: ${config.checkIntervalMs}ms`);
  Logger.info(`   Trading: ${config.enableTrading ? 'ENABLED' : 'DISABLED'}`);

  // Validate configuration
  if (!validateConfig(config)) {
    Logger.error('❌ Invalid configuration. Please check your .env file.');
    process.exit(1);
  }

  // Create connection
  const connection = createConnection(config.rpcEndpoint);
  
  try {
    const version = await connection.getVersion();
    Logger.success(`✅ Connected to Solana RPC (version: ${version['solana-core']})`);
  } catch (error) {
    Logger.error('❌ Failed to connect to Solana RPC:', error);
    process.exit(1);
  }

  // Load wallet
  let wallet = null;
  if (config.walletPrivateKey) {
    wallet = loadKeypair(config.walletPrivateKey);
    if (wallet) {
      Logger.success(`✅ Wallet loaded: ${wallet.publicKey.toString()}`);
    } else {
      Logger.error('❌ Failed to load wallet');
      if (config.enableTrading) {
        process.exit(1);
      }
    }
  }

  // Create and start bot
  const bot = new ArbitrageBot(connection, wallet, config);

  // Handle graceful shutdown
  process.on('SIGINT', async () => {
    Logger.info('\n👋 Shutting down gracefully...');
    await bot.stop();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    Logger.info('\n👋 Shutting down gracefully...');
    await bot.stop();
    process.exit(0);
  });

  // Start the bot
  await bot.start();
}

// Run the bot
main().catch((error) => {
  Logger.error('Fatal error:', error);
  process.exit(1);
});

import { Config } from '../types';
import dotenv from 'dotenv';
import { Logger } from './helpers';

dotenv.config();

export function loadConfig(): Config {
  const config: Config = {
    rpcEndpoint: process.env.RPC_ENDPOINT || 'https://api.mainnet-beta.solana.com',
    walletPrivateKey: process.env.WALLET_PRIVATE_KEY || '',
    minProfitPercentage: parseFloat(process.env.MIN_PROFIT_PERCENTAGE || '0.5'),
    maxTradeSizeSOL: parseFloat(process.env.MAX_TRADE_SIZE_SOL || '1.0'),
    slippageTolerance: parseFloat(process.env.SLIPPAGE_TOLERANCE || '1.0'),
    checkIntervalMs: parseInt(process.env.CHECK_INTERVAL_MS || '5000'),
    enableTrading: process.env.ENABLE_TRADING === 'true',
  };

  if (!config.walletPrivateKey) {
    Logger.warn('⚠️  Warning: WALLET_PRIVATE_KEY not set. Trading will not work.');
  }

  return config;
}

export function validateConfig(config: Config): boolean {
  if (config.minProfitPercentage < 0) {
    Logger.error('MIN_PROFIT_PERCENTAGE must be positive');
    return false;
  }

  if (config.maxTradeSizeSOL <= 0) {
    Logger.error('MAX_TRADE_SIZE_SOL must be positive');
    return false;
  }

  if (config.slippageTolerance < 0 || config.slippageTolerance > 100) {
    Logger.error('SLIPPAGE_TOLERANCE must be between 0 and 100');
    return false;
  }

  if (config.checkIntervalMs < 1000) {
    Logger.error('CHECK_INTERVAL_MS must be at least 1000ms');
    return false;
  }

  return true;
}

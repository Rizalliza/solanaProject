import { Connection, Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

export class Logger {
  static info(message: string, ...args: any[]): void {
    console.log(`[INFO] ${new Date().toISOString()} - ${message}`, ...args);
  }

  static error(message: string, ...args: any[]): void {
    console.error(`[ERROR] ${new Date().toISOString()} - ${message}`, ...args);
  }

  static warn(message: string, ...args: any[]): void {
    console.warn(`[WARN] ${new Date().toISOString()} - ${message}`, ...args);
  }

  static success(message: string, ...args: any[]): void {
    console.log(`[SUCCESS] ${new Date().toISOString()} - ${message}`, ...args);
  }
}

export function createConnection(rpcEndpoint: string): Connection {
  return new Connection(rpcEndpoint, 'confirmed');
}

export function loadKeypair(privateKey: string): Keypair | null {
  try {
    const decoded = bs58.decode(privateKey);
    return Keypair.fromSecretKey(decoded);
  } catch (error) {
    Logger.error('Failed to load keypair: Invalid private key format');
    return null;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function formatNumber(num: number, decimals: number = 4): string {
  return num.toFixed(decimals);
}

export function calculateProfitPercentage(buyPrice: number, sellPrice: number): number {
  return ((sellPrice - buyPrice) / buyPrice) * 100;
}

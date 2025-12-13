export interface TokenInfo {
  mint: string;
  decimals: number;
  symbol: string;
}

export interface PriceQuote {
  dex: string;
  inputAmount: number;
  outputAmount: number;
  price: number;
  path?: string[];
}

export interface ArbitrageOpportunity {
  tokenA: TokenInfo;
  tokenB: TokenInfo;
  buyDex: string;
  sellDex: string;
  buyPrice: number;
  sellPrice: number;
  profitPercentage: number;
  estimatedProfit: number;
}

export interface Config {
  rpcEndpoint: string;
  walletPrivateKey: string;
  minProfitPercentage: number;
  maxTradeSizeSOL: number;
  slippageTolerance: number;
  checkIntervalMs: number;
  enableTrading: boolean;
}

export interface DEXInterface {
  name: string;
  getPrice(tokenA: string, tokenB: string, amount: number): Promise<PriceQuote | null>;
  executeTrade?(tokenA: string, tokenB: string, amount: number): Promise<string>;
}

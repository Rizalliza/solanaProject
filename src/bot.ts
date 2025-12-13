import { Connection, Keypair } from '@solana/web3.js';
import { ArbitrageOpportunity, Config, DEXInterface, PriceQuote, TokenInfo } from './types';
import { Logger, calculateProfitPercentage, formatNumber, sleep } from './utils/helpers';
import { RaydiumDEX } from './dexes/raydium';
import { OrcaDEX } from './dexes/orca';
import { MeteoraDEX } from './dexes/meteora';

export class ArbitrageBot {
  private connection: Connection;
  private wallet: Keypair | null;
  private config: Config;
  private dexes: DEXInterface[];
  private isRunning: boolean = false;

  // Common Solana token addresses
  private readonly tokens: TokenInfo[] = [
    { mint: 'So11111111111111111111111111111111111111112', decimals: 9, symbol: 'SOL' },
    { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' },
    { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6, symbol: 'USDT' },
  ];

  constructor(connection: Connection, wallet: Keypair | null, config: Config) {
    this.connection = connection;
    this.wallet = wallet;
    this.config = config;
    
    // Initialize DEX integrations
    this.dexes = [
      new RaydiumDEX(connection),
      new OrcaDEX(connection),
      new MeteoraDEX(connection),
    ];
  }

  async start(): Promise<void> {
    Logger.info('🚀 Starting Solana Arbitrage Bot');
    Logger.info(`📊 Monitoring DEXes: ${this.dexes.map(d => d.name).join(', ')}`);
    Logger.info(`💰 Min Profit Threshold: ${this.config.minProfitPercentage}%`);
    Logger.info(`💵 Max Trade Size: ${this.config.maxTradeSizeSOL} SOL`);
    Logger.info(`⚙️  Trading Enabled: ${this.config.enableTrading ? 'YES' : 'NO (DRY RUN)'}`);

    if (!this.wallet && this.config.enableTrading) {
      Logger.error('❌ Cannot enable trading without a valid wallet');
      return;
    }

    this.isRunning = true;
    await this.run();
  }

  async stop(): Promise<void> {
    Logger.info('🛑 Stopping Arbitrage Bot');
    this.isRunning = false;
  }

  private async run(): Promise<void> {
    while (this.isRunning) {
      try {
        await this.checkArbitrageOpportunities();
      } catch (error) {
        Logger.error('Error in main loop:', error);
      }

      // Wait before next check
      await sleep(this.config.checkIntervalMs);
    }
  }

  private async checkArbitrageOpportunities(): Promise<void> {
    Logger.info('🔍 Checking for arbitrage opportunities...');

    // Check all token pairs
    for (let i = 0; i < this.tokens.length; i++) {
      for (let j = i + 1; j < this.tokens.length; j++) {
        const tokenA = this.tokens[i];
        const tokenB = this.tokens[j];

        await this.findArbitrage(tokenA, tokenB);
      }
    }
  }

  private async findArbitrage(tokenA: TokenInfo, tokenB: TokenInfo): Promise<void> {
    // Note: Using 1 unit as a standard for price comparison across DEXes
    // In production, calculate appropriate amount based on token decimals:
    // e.g., const amount = Math.pow(10, tokenA.decimals - 2) for 0.01 tokens
    // or make this configurable per token pair based on liquidity
    const amount = 1;
    
    // Get prices from all DEXes
    const prices: Map<string, PriceQuote | null> = new Map();
    
    for (const dex of this.dexes) {
      try {
        const price = await dex.getPrice(tokenA.mint, tokenB.mint, amount);
        prices.set(dex.name, price);
      } catch (error) {
        Logger.error(`Error fetching price from ${dex.name}:`, error);
        prices.set(dex.name, null);
      }
    }

    // Find arbitrage opportunities
    const validPrices = Array.from(prices.entries())
      .filter(([_, quote]) => quote !== null)
      .map(([dex, quote]) => ({ dex, quote: quote! }));

    if (validPrices.length < 2) {
      // Need at least 2 DEXes with valid prices
      return;
    }

    // Find best buy and sell opportunities
    for (let i = 0; i < validPrices.length; i++) {
      for (let j = 0; j < validPrices.length; j++) {
        if (i === j) continue;

        const buyDex = validPrices[i];
        const sellDex = validPrices[j];

        const profitPercentage = calculateProfitPercentage(
          buyDex.quote.price,
          sellDex.quote.price
        );

        if (profitPercentage > this.config.minProfitPercentage) {
          const opportunity: ArbitrageOpportunity = {
            tokenA,
            tokenB,
            buyDex: buyDex.dex,
            sellDex: sellDex.dex,
            buyPrice: buyDex.quote.price,
            sellPrice: sellDex.quote.price,
            profitPercentage,
            estimatedProfit: this.config.maxTradeSizeSOL * (profitPercentage / 100),
          };

          await this.handleOpportunity(opportunity);
        }
      }
    }
  }

  private async handleOpportunity(opportunity: ArbitrageOpportunity): Promise<void> {
    Logger.success('💎 ARBITRAGE OPPORTUNITY FOUND!');
    Logger.info(`   Token Pair: ${opportunity.tokenA.symbol}/${opportunity.tokenB.symbol}`);
    Logger.info(`   Buy on: ${opportunity.buyDex} @ ${formatNumber(opportunity.buyPrice)}`);
    Logger.info(`   Sell on: ${opportunity.sellDex} @ ${formatNumber(opportunity.sellPrice)}`);
    Logger.info(`   Profit: ${formatNumber(opportunity.profitPercentage)}%`);
    Logger.info(`   Estimated Profit: ${formatNumber(opportunity.estimatedProfit)} SOL`);

    if (this.config.enableTrading && this.wallet) {
      try {
        await this.executeArbitrage(opportunity);
      } catch (error) {
        Logger.error('Failed to execute arbitrage:', error);
      }
    } else {
      Logger.info('   ⚠️  Trading disabled - this is a dry run');
    }
  }

  private async executeArbitrage(opportunity: ArbitrageOpportunity): Promise<void> {
    Logger.info('⚡ Executing arbitrage trade...');

    // In production, you would:
    // 1. Buy on the cheaper DEX
    // 2. Wait for transaction confirmation
    // 3. Calculate actual amount received from buy
    // 4. Sell the received amount on the more expensive DEX
    // 5. Handle errors and rollbacks
    
    const buyDex = this.dexes.find(d => d.name === opportunity.buyDex);
    const sellDex = this.dexes.find(d => d.name === opportunity.sellDex);

    if (!buyDex || !sellDex) {
      throw new Error('DEX not found');
    }

    // Execute buy trade
    if (buyDex.executeTrade) {
      const buyTxSig = await buyDex.executeTrade(
        opportunity.tokenA.mint,
        opportunity.tokenB.mint,
        this.config.maxTradeSizeSOL
      );
      Logger.success(`✅ Buy transaction: ${buyTxSig}`);
      
      // In production: Wait for proper transaction confirmation
      // Use connection.confirmTransaction() with transaction signature
      // and appropriate commitment level (e.g., 'confirmed' or 'finalized')
      // Example:
      // const latestBlockhash = await this.connection.getLatestBlockhash();
      // await this.connection.confirmTransaction({
      //   signature: buyTxSig,
      //   blockhash: latestBlockhash.blockhash,
      //   lastValidBlockHeight: latestBlockhash.lastValidBlockHeight
      // }, 'confirmed');
      await sleep(1000); // Placeholder - replace with proper confirmation
    }

    // Execute sell trade
    // Note: In production, use the actual amount received from the buy trade
    if (sellDex.executeTrade) {
      const sellTxSig = await sellDex.executeTrade(
        opportunity.tokenB.mint,
        opportunity.tokenA.mint,
        this.config.maxTradeSizeSOL // Should use actual amount from buy
      );
      Logger.success(`✅ Sell transaction: ${sellTxSig}`);
    }
  }
}

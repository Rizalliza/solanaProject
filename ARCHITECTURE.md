# Arbitrage Bot Architecture

## Overview

This Solana arbitrage bot is designed to detect and execute profitable trading opportunities across multiple decentralized exchanges (DEXs) on the Solana blockchain.

## Core Components

### 1. Bot Core (`src/bot.ts`)

The main `ArbitrageBot` class orchestrates all bot operations:

- **Initialization**: Sets up connections to Solana RPC and DEXs
- **Main Loop**: Continuously checks for arbitrage opportunities
- **Opportunity Detection**: Compares prices across DEXs
- **Trade Execution**: Executes buy and sell orders when profitable opportunities are found

### 2. DEX Integrations (`src/dexes/`)

Each DEX has its own integration module implementing the `DEXInterface`:

- **`raydium.ts`**: Raydium DEX integration
- **`orca.ts`**: Orca DEX integration  
- **`meteora.ts`**: Meteora DEX integration

All DEX modules implement:
- `getPrice()`: Fetches the current price for a token pair
- `executeTrade()`: Executes a swap transaction

### 3. Type Definitions (`src/types/index.ts`)

TypeScript interfaces for:
- Token information
- Price quotes
- Arbitrage opportunities
- Configuration
- DEX interface contract

### 4. Utilities (`src/utils/`)

Helper functions and utilities:
- **`config.ts`**: Configuration loading and validation
- **`helpers.ts`**: Common utilities (logging, formatting, calculations)

## Arbitrage Detection Algorithm

```
1. For each token pair (e.g., SOL/USDC):
   a. Query prices from all DEXs
   b. Find the lowest price (best buy)
   c. Find the highest price (best sell)
   d. Calculate profit percentage
   
2. If profit > minimum threshold:
   a. Log the opportunity
   b. If trading enabled:
      - Execute buy on cheaper DEX
      - Execute sell on expensive DEX
```

## Trade Execution Flow

```
1. Opportunity Detected
   ↓
2. Validate Configuration
   ↓
3. Execute Buy Order on DEX A
   ↓
4. Wait for Confirmation
   ↓
5. Execute Sell Order on DEX B
   ↓
6. Wait for Confirmation
   ↓
7. Calculate Actual Profit
```

## Extending the Bot

### Adding New Tokens

Edit `src/bot.ts` and add to the `tokens` array:

```typescript
private readonly tokens: TokenInfo[] = [
  { mint: 'So11111111111111111111111111111111111111112', decimals: 9, symbol: 'SOL' },
  { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' },
  // Add your token here
  { mint: 'YOUR_TOKEN_MINT_ADDRESS', decimals: 9, symbol: 'TOKEN' },
];
```

### Adding New DEXs

1. Create a new file `src/dexes/newdex.ts`:

```typescript
import { Connection } from '@solana/web3.js';
import { DEXInterface, PriceQuote } from '../types';
import { Logger } from '../utils/helpers';

export class NewDEX implements DEXInterface {
  name = 'NewDEX';
  private connection: Connection;

  constructor(connection: Connection) {
    this.connection = connection;
  }

  async getPrice(tokenA: string, tokenB: string, amount: number): Promise<PriceQuote | null> {
    // Implement price fetching logic
    return null;
  }

  async executeTrade(tokenA: string, tokenB: string, amount: number): Promise<string> {
    // Implement trade execution logic
    throw new Error('Not implemented');
  }
}
```

2. Add to `src/bot.ts`:

```typescript
import { NewDEX } from './dexes/newdex';

// In constructor
this.dexes = [
  new RaydiumDEX(connection),
  new OrcaDEX(connection),
  new MeteoraDEX(connection),
  new NewDEX(connection), // Add here
];
```

### Implementing Real DEX Integration

#### Example: Raydium Integration

```typescript
async getPrice(tokenA: string, tokenB: string, amount: number): Promise<PriceQuote | null> {
  // 1. Import Raydium SDK
  const { Liquidity, Currency, Token, WSOL } = require('@raydium-io/raydium-sdk');
  
  // 2. Find liquidity pool for token pair
  const poolKeys = await this.findPoolKeys(tokenA, tokenB);
  
  // 3. Fetch pool info
  const poolInfo = await Liquidity.fetchInfo({ connection: this.connection, poolKeys });
  
  // 4. Calculate output amount
  const { amountOut } = Liquidity.computeAmountOut({
    poolKeys,
    poolInfo,
    amountIn: amount,
    currencyOut: new Token(/* ... */),
    slippage: new Percent(1, 100),
  });
  
  // 5. Return quote
  return {
    dex: this.name,
    inputAmount: amount,
    outputAmount: amountOut.toNumber(),
    price: amountOut.toNumber() / amount,
  };
}
```

## Configuration Options

### Environment Variables

All configuration is done through environment variables:

- **`RPC_ENDPOINT`**: Your Solana RPC node URL
- **`WALLET_PRIVATE_KEY`**: Base58-encoded private key
- **`MIN_PROFIT_PERCENTAGE`**: Minimum profit to execute (e.g., 0.5 = 0.5%)
- **`MAX_TRADE_SIZE_SOL`**: Maximum trade size in SOL
- **`SLIPPAGE_TOLERANCE`**: Maximum acceptable slippage
- **`CHECK_INTERVAL_MS`**: Time between checks in milliseconds
- **`ENABLE_TRADING`**: Set to "true" to enable real trading

## Performance Optimization

### Tips for Production Use

1. **Use a fast RPC endpoint**: Consider paid services like QuickNode or Alchemy
2. **Optimize check interval**: Balance between speed and API rate limits
3. **Cache pool data**: Reduce redundant API calls
4. **Parallel price fetching**: Query all DEXs simultaneously
5. **Monitor gas costs**: Ensure profits exceed transaction fees

## Risk Management

### Built-in Safety Features

1. **Profit Threshold**: Only trades above minimum profit
2. **Trade Size Limits**: Caps maximum position size
3. **Slippage Control**: Rejects trades with excessive slippage
4. **Dry Run Mode**: Test without real money
5. **Error Recovery**: Graceful handling of failures

### Additional Considerations

- **Impermanent Loss**: Consider when holding positions
- **Network Congestion**: High fees during busy periods
- **MEV/Front-running**: Be aware of transaction ordering
- **Liquidity Depth**: Large trades may move prices
- **Transaction Fees**: Must exceed profit for viability

## Monitoring and Logging

The bot includes comprehensive logging:

- **INFO**: General operation status
- **SUCCESS**: Successful operations (trades, connections)
- **WARN**: Warnings (missing config, etc.)
- **ERROR**: Error conditions

All logs include timestamps for debugging and analysis.

## Testing Strategy

### Dry Run Testing

1. Set `ENABLE_TRADING=false`
2. Run the bot
3. Monitor detected opportunities
4. Verify profit calculations
5. Check execution logic (without real trades)

### Small Trade Testing

1. Set `MAX_TRADE_SIZE_SOL=0.01`
2. Set `ENABLE_TRADING=true`
3. Monitor first few trades closely
4. Verify actual profits match estimates
5. Gradually increase trade size

## Common Issues and Solutions

### Issue: No opportunities detected
**Solution**: 
- Lower `MIN_PROFIT_PERCENTAGE`
- Check if DEX integrations are working
- Verify token pairs have liquidity

### Issue: Trades failing
**Solution**:
- Check wallet balance (SOL for fees)
- Verify RPC endpoint is working
- Increase `SLIPPAGE_TOLERANCE`
- Check DEX-specific errors

### Issue: Unprofitable after fees
**Solution**:
- Increase `MIN_PROFIT_PERCENTAGE`
- Reduce trade frequency
- Optimize gas usage
- Consider larger trade sizes

## Future Enhancements

Potential improvements:

1. **Multi-hop routes**: A→B→C arbitrage
2. **Flash loans**: Execute without capital
3. **MEV protection**: Private transactions
4. **Advanced strategies**: Statistical arbitrage
5. **Machine learning**: Price prediction
6. **Portfolio management**: Multi-token strategies
7. **Web dashboard**: Real-time monitoring UI
8. **Telegram alerts**: Instant notifications
9. **Backtesting**: Historical data analysis
10. **Risk analytics**: Sharpe ratio, drawdown, etc.

# Solana Arbitrage Bot

A sophisticated arbitrage bot for the Solana blockchain that monitors and executes arbitrage opportunities across three major decentralized exchanges (DEXs): Raydium, Orca, and Meteora.

## Features

- 🔄 **Multi-DEX Support**: Monitors prices across Raydium, Orca, and Meteora
- 💰 **Automated Arbitrage Detection**: Continuously scans for profitable price differences
- ⚡ **Fast Execution**: Built on Solana for high-speed transactions
- 🛡️ **Risk Management**: Configurable profit thresholds and trade size limits
- 📊 **Real-time Monitoring**: Live price tracking and opportunity alerts
- 🔐 **Secure**: Private key management with environment variables
- 🧪 **Dry Run Mode**: Test the bot without executing real trades

## Prerequisites

- Node.js v16 or higher
- A Solana wallet with some SOL for trading and transaction fees
- RPC endpoint (free options: https://api.mainnet-beta.solana.com or paid services like QuickNode, Alchemy)

## Installation

1. Clone the repository:
```bash
git clone https://github.com/Rizalliza/solanaProject.git
cd solanaProject
```

2. Install dependencies:
```bash
npm install
```

3. Configure environment variables:
```bash
cp .env.example .env
```

Edit `.env` and configure your settings:
```env
RPC_ENDPOINT=https://api.mainnet-beta.solana.com
WALLET_PRIVATE_KEY=your_base58_encoded_private_key
MIN_PROFIT_PERCENTAGE=0.5
MAX_TRADE_SIZE_SOL=1.0
SLIPPAGE_TOLERANCE=1.0
CHECK_INTERVAL_MS=5000
ENABLE_TRADING=false
```

## Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `RPC_ENDPOINT` | Solana RPC endpoint URL | `https://api.mainnet-beta.solana.com` |
| `WALLET_PRIVATE_KEY` | Your wallet's private key (base58 encoded) | - |
| `MIN_PROFIT_PERCENTAGE` | Minimum profit threshold to execute trades | `0.5` |
| `MAX_TRADE_SIZE_SOL` | Maximum amount to trade in SOL | `1.0` |
| `SLIPPAGE_TOLERANCE` | Acceptable slippage percentage | `1.0` |
| `CHECK_INTERVAL_MS` | How often to check for opportunities (ms) | `5000` |
| `ENABLE_TRADING` | Enable actual trading (false = dry run) | `false` |

## Usage

### Development Mode (with ts-node)
```bash
npm run dev
```

### Production Mode

1. Build the project:
```bash
npm run build
```

2. Start the bot:
```bash
npm start
```

## How It Works

1. **Price Monitoring**: The bot continuously queries prices for token pairs across Raydium, Orca, and Meteora
2. **Opportunity Detection**: Identifies price discrepancies between DEXs that exceed the minimum profit threshold
3. **Trade Execution**: When an opportunity is found:
   - Buys the token on the cheaper DEX
   - Sells the token on the more expensive DEX
   - Captures the price difference as profit
4. **Risk Management**: Only executes trades within configured size and profit limits

## Monitored Token Pairs

By default, the bot monitors these tokens:
- SOL (Solana)
- USDC (USD Coin)
- USDT (Tether)

You can add more tokens by editing `src/bot.ts` and adding token information to the `tokens` array.

## Safety Features

- **Dry Run Mode**: Test without risking funds by setting `ENABLE_TRADING=false`
- **Profit Threshold**: Only executes trades above your minimum profit percentage
- **Trade Size Limits**: Caps the maximum amount per trade
- **Slippage Protection**: Configurable slippage tolerance
- **Error Handling**: Comprehensive error catching and logging

## Important Notes

⚠️ **DISCLAIMER**: This bot is provided for educational purposes. Cryptocurrency trading involves substantial risk. Always:
- Start with small amounts
- Test thoroughly in dry run mode
- Understand the risks of arbitrage trading
- Be aware of transaction fees and slippage
- Never invest more than you can afford to lose

## Development

### Project Structure
```
solanaProject/
├── src/
│   ├── dexes/          # DEX integration modules
│   │   ├── raydium.ts
│   │   ├── orca.ts
│   │   └── meteora.ts
│   ├── types/          # TypeScript type definitions
│   │   └── index.ts
│   ├── utils/          # Utility functions
│   │   ├── config.ts
│   │   └── helpers.ts
│   ├── bot.ts          # Main arbitrage bot logic
│   └── index.ts        # Entry point
├── .env.example        # Example environment configuration
├── package.json
└── tsconfig.json
```

### Adding New DEXs

To add support for additional DEXs:

1. Create a new file in `src/dexes/` (e.g., `newdex.ts`)
2. Implement the `DEXInterface` interface
3. Add the DEX to the `dexes` array in `src/bot.ts`

### Building

```bash
npm run build
```

### Linting

```bash
npm run lint
```

### Formatting

```bash
npm run format
```

## Extending Functionality

### Current Implementation Status

The current implementation provides a **framework** for arbitrage trading. The DEX integrations (`raydium.ts`, `orca.ts`, `meteora.ts`) contain placeholder implementations that need to be completed with actual SDK integrations:

1. **Raydium**: Requires full integration with `@raydium-io/raydium-sdk`
2. **Orca**: Requires full integration with `@orca-so/sdk`
3. **Meteora**: Requires integration with Meteora's SDK

To complete the implementation:
- Implement actual pool queries in each DEX's `getPrice()` method
- Implement transaction building in each DEX's `executeTrade()` method
- Add proper error handling and retry logic
- Implement transaction confirmation monitoring

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## Support

For issues, questions, or contributions, please open an issue on GitHub.


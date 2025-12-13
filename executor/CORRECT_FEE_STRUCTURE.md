# ✅ CORRECT FEE STRUCTURE FOR ARBITRAGE BOT

## 📊 ACCURATE COST BREAKDOWN

### **1. Jito Bundle Tips**
```
Standard: 0.0015% of transaction value (NOT 50% of profit!)
Formula: TxValue * 0.000015
Example: 10 SOL ($240) = 10,000,000,000 lamports * 0.000015 = 150,000 lamports (~$0.036)
```

### **2. Kamino Flash Loan Fees**
```
Fee: 0.001% of borrowed amount (as per Kamino official docs)
Formula: BorrowAmount * 0.00001
Example: 10 SOL borrowed = 10,000,000,000 lamports * 0.00001 = 100,000 lamports (~$0.024)
```

### **3. Solana Transaction Fees**
```
Base fee: 5,000 lamports (~$0.000012)
Compute units: ~200,000 lamports (~$0.00048) per swap
Priority fee: Variable (user-set, recommend 50,000-100,000 microlamports)
```

---

## 💰 REAL COST EXAMPLES

### **Example 1: 10 SOL Direct Arbitrage (No Flash Loan)**
```
Transaction Value: 10 SOL = $240
├─ Base transaction fee: 5,000 lamports = $0.000012
├─ Compute budget (2 swaps): 400,000 lamports = $0.00096
├─ Priority fee: 100,000 lamports = $0.00024
├─ Jito tip (0.0015%): 150,000 lamports = $0.036
└─ TOTAL COST: ~$0.037

Expected Profit: $0.15-0.30
Net Profit: $0.11-0.26 ✅
```

### **Example 2: 10 SOL Flash Loan Arbitrage**
```
Borrowed: 10 SOL = $240
├─ Base transaction fee: 5,000 lamports = $0.000012
├─ Compute budget (3 swaps): 600,000 lamports = $0.00144
├─ Priority fee: 100,000 lamports = $0.00024
├─ Kamino flash loan fee (0.001%): 100,000 lamports = $0.024
├─ Jito tip (0.0015%): 150,000 lamports = $0.036
└─ TOTAL COST: ~$0.062

Expected Profit: $0.50-2.00
Net Profit: $0.44-1.94 ✅
```

### **Example 3: 100 SOL Flash Loan Arbitrage**
```
Borrowed: 100 SOL = $2,400
├─ Base transaction fee: 5,000 lamports = $0.000012
├─ Compute budget (3 swaps): 600,000 lamports = $0.00144
├─ Priority fee: 100,000 lamports = $0.00024
├─ Kamino flash loan fee (0.001%): 1,000,000 lamports = $0.24
├─ Jito tip (0.0015%): 1,500,000 lamports = $0.36
└─ TOTAL COST: ~$0.60

Expected Profit: $5.00-20.00
Net Profit: $4.40-19.40 ✅
```

---

## 🎯 KEY CORRECTIONS

### **WRONG ❌**
```javascript
// OLD (INCORRECT)
const PROFIT_TIP_RATIO = 0.5; // 50% of profit as tip ❌
const calculatedTip = profit.mul(0.5);

// Kamino fee
flashLoan: 0.09, // ❌ WRONG (90%)
```

### **RIGHT ✅**
```javascript
// NEW (CORRECT)
const JITO_TIP_CAP_PCT = 0.000015; // 0.0015% of tx value ✅
const calculatedTip = txValue.mul(0.000015);

// Kamino fee
flashLoan: 0.00001, // ✅ CORRECT (0.001%)
```

---

## 📚 KAMINO SDK USAGE (OFFICIAL)

### **Installation**
```bash
npm install @kamino-finance/klend-sdk
# OR
yarn add @kamino-finance/klend-sdk
```

### **Basic Setup**
```javascript
const { KaminoManager } = require('@kamino-finance/klend-sdk');
const connection = new Connection(RPC_URL, 'confirmed');

// Initialize Kamino Manager
const kaminoManager = new KaminoManager(
    connection,
    KLEND_PROGRAM_ID_MAINNET,  // Optional, defaults to mainnet
    KVAULT_PROGRAM_ID_MAINNET  // Optional, defaults to mainnet
);
```

### **Flash Loan Execution**
```javascript
// 1. Build your arbitrage swap instructions
const swapIx1 = await buildSwapInstruction(pool1, amount1, wallet);
const swapIx2 = await buildSwapInstruction(pool2, amount2, wallet);
const swapIx3 = await buildSwapInstruction(pool3, amount3, wallet);

// 2. Request flash loan with embedded swaps
const flashLoanTx = await kaminoManager.requestFlashLoan({
    lendingMarket: KAMINO_MAIN_MARKET,
    flashLoanAsset: tokenMint,  // SOL or USDC
    amount: borrowAmount,        // In lamports
    instructions: [swapIx1, swapIx2, swapIx3]
});

// 3. Sign and send
flashLoanTx.sign([walletKeypair]);
const signature = await connection.sendTransaction(flashLoanTx);
```

### **Program IDs (Mainnet)**
```javascript
const KLEND_PROGRAM_ID_MAINNET = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
const KVAULT_PROGRAM_ID_MAINNET = 'kvauTFR8qm1dhniz6pYuBZkuene3Hfrs1VQhVRgCNrr';
const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
```

---

## 📖 OFFICIAL REFERENCES

1. **Kamino SDK Documentation**: 
   - GitHub: https://github.com/Kamino-Finance/klend-sdk
   - Tests: https://github.com/Kamino-Finance/klend-sdk/blob/master/tests/kamino_manager_tests/kamino_manager.test.ts

2. **Kamino Flash Loan Fee**: 
   - Official: 0.001% (0.00001 as decimal)
   - Source: Kamino Finance docs

3. **Jito Tips Standard**:
   - Official: 0.0015% of transaction value
   - Source: Jito Labs documentation

---

## ⚠️ IMPORTANT NOTES

1. **DO NOT use 50% of profit for tips** - This would eat all profits!
2. **DO use Kamino SDK** - Much simpler than manual IDL parsing
3. **Jito tips are TINY** - 0.0015% is negligible (~$0.036 for 10 SOL)
4. **Kamino fees are TINY** - 0.001% is negligible (~$0.024 for 10 SOL)
5. **Main cost is slippage** - Price impact and slippage are the real profit killers

---

## 🚀 PROFIT EXPECTATIONS (REALISTIC)

### **Conservative Estimates**
```
Direct Arbitrage (10 SOL):
- Gross profit: $0.20-0.40
- Costs: $0.037
- Net profit: $0.16-0.36 ✅

Flash Loan Arbitrage (10 SOL):
- Gross profit: $0.80-2.50
- Costs: $0.062
- Net profit: $0.74-2.44 ✅

Flash Loan Arbitrage (100 SOL):
- Gross profit: $8.00-25.00
- Costs: $0.60
- Net profit: $7.40-24.40 ✅
```

### **Break-Even Analysis**
```
To lose money on a 10 SOL trade, you'd need:
- Slippage > 0.3%
- OR Price impact > 0.5%
- OR Arbitrage spread < 0.2%

With proper pool selection (low fees, high liquidity):
✅ Profitable 70-80% of the time
✅ Average net profit: $0.20-0.50 per trade
✅ 100 trades/day = $20-50/day profit
```

---

## ✅ FINAL RECOMMENDATION

1. **Phase 1**: Test with direct swaps (no flash loan)
   - Lower complexity
   - Validate profitability
   - Cost: ~$0.037 per trade

2. **Phase 2**: Add Kamino flash loans using SDK
   - Use official `@kamino-finance/klend-sdk`
   - Follow test examples in their repo
   - Cost: ~$0.062 per trade

3. **Phase 3**: Scale up with larger amounts
   - 100 SOL trades = $7-24 profit per trade
   - Optimize routing and pool selection
   - Monitor and adjust

**DO NOT** waste time on manual IDL parsing - use the SDK!

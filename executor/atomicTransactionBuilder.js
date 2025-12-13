// execution/atomicTransactionBuilder.js
/**
 * Atomic Transaction Builder
 * Builds atomic flash loan arbitrage transactions with proper lookup table handling
 */

const {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  ComputeBudgetProgram
} = require('@solana/web3.js');
const logger = require('../logger');

/**
 * Get Jito tip accounts and create tip instruction
 * @param {Connection} connection 
 * @returns {Promise<TransactionInstruction>}
 */
async function createJitoTipInstruction(connection) {
  try {
    // Get tip accounts from Jito
    const response = await connection._rpcRequest('getTipAccounts', []);
    const tipAccounts = response.result || [];

    if (tipAccounts.length === 0) {
      // Fallback to known Jito tip account
      const fallbackTipAccount = new PublicKey('96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5');
      return new TransactionInstruction({
        programId: fallbackTipAccount,
        keys: [{ pubkey: fallbackTipAccount, isSigner: false, isWritable: true }],
        data: Buffer.alloc(0)
      });
    }

    // Use first tip account
    const tipAccountKey = new PublicKey(tipAccounts[0]);
    return new TransactionInstruction({
      programId: tipAccountKey,
      keys: [{ pubkey: tipAccountKey, isSigner: false, isWritable: true }],
      data: Buffer.alloc(0)
    });
  } catch (error) {
    logger.warn('AtomicTxBuilder', `Failed to get Jito tip accounts: ${error.message}`);
    // Fallback to known Jito tip account
    const fallbackTipAccount = new PublicKey('96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5');
    return new TransactionInstruction({
      programId: fallbackTipAccount,
      keys: [{ pubkey: fallbackTipAccount, isSigner: false, isWritable: true }],
      data: Buffer.alloc(0)
    });
  }
}

/**
 * Build atomic arbitrage transaction with proper lookup table deduplication
 * @param {Object} params - Transaction building parameters
 * @returns {Promise<Object>} Built transaction and metadata
 */
async function buildAtomicArbitrageTransaction(params) {
  const {
    flashLoanAmount,
    firstSwap,
    secondSwap,
    userWallet,
    connection,
    maxComputeUnits,
    priorityFeeLamports,
    usdcToSolQuote,
    solToUsdcQuote
  } = params;

  try {
    logger.info('AtomicTxBuilder', '🏗️ Building atomic transaction with enhanced validation');

    // Step 1: Build compute budget instructions
    const computeBudgetIx = ComputeBudgetProgram.setComputeUnitLimit({
      units: maxComputeUnits || 1400000
    });

    const priorityFeeIx = ComputeBudgetProgram.setComputeUnitPrice({
      microLamports: priorityFeeLamports || 50000
    });

    // Step 2: Build Solend flash borrow instruction
    const SolendFlashLoanSDK = require('../utilities/solendFlashLoanSDK');
    const borrowIx = await SolendFlashLoanSDK.createSolendFlashBorrowInstruction({
      amount: BigInt(flashLoanAmount),
      userWallet,
      isUsdcBorrow: true,
      connection
    });

    // Step 3: Build Jupiter swap instructions
    const JupiterSDK = require('../utilities/jupiterSDK');

    const firstSwapInstruction = await JupiterSDK.createJupiterSwapInstruction({
      quote: usdcToSolQuote,
      userPublicKey: userWallet,
      wrapAndUnwrapSol: true,
      useSharedAccounts: true
    });

    const secondSwapInstruction = await JupiterSDK.createJupiterSwapInstruction({
      quote: solToUsdcQuote,
      userPublicKey: userWallet,
      wrapAndUnwrapSol: true,
      useSharedAccounts: true
    });

    // Step 4: Build flash repay instruction
    const flashLoanFeeRaw = SolendFlashLoanSDK.calculateFlashLoanFee({ amount: BigInt(flashLoanAmount) });
    const repayAmount = BigInt(flashLoanAmount) + flashLoanFeeRaw;

    const repayIx = await SolendFlashLoanSDK.createSolendFlashRepayInstruction({
      amount: repayAmount,
      userWallet,
      isUsdcRepay: true,
      connection
    });

    // Step 5: Create Jito tip instruction
    const tipInstruction = await createJitoTipInstruction(connection);

    // Step 6: Collect all instructions
    const atomicInstructions = [
      computeBudgetIx,
      priorityFeeIx,
      borrowIx,
      firstSwapInstruction.swapInstruction,
      secondSwapInstruction.swapInstruction,
      repayIx,
      tipInstruction // Add tip instruction for Jito bundle
    ];

    // Step 7: Deduplicate lookup tables to prevent "encoding overruns Uint8Array"
    const rawAddressTables = [
      ...(firstSwapInstruction.addressLookupTableAddresses || []),
      ...(secondSwapInstruction.addressLookupTableAddresses || [])
    ];

    // Remove duplicates using Set
    const addressLookupTables = Array.from(new Set(rawAddressTables));

    logger.info('AtomicTxBuilder', `📋 Lookup tables: ${rawAddressTables.length} → ${addressLookupTables.length} (deduplicated)`);

    // Step 8: Resolve address lookup tables
    const lookupTableAccounts = [];
    if (addressLookupTables.length > 0) {
      for (const tableAddress of addressLookupTables) {
        try {
          const accountInfo = await connection.getAddressLookupTable(
            new PublicKey(tableAddress)
          );
          if (accountInfo.value) {
            lookupTableAccounts.push(accountInfo.value);
          }
        } catch (err) {
          logger.warn('AtomicTxBuilder', `⚠️ Could not fetch LUT: ${tableAddress}`);
        }
      }
    }

    // Step 9: Get recent blockhash
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();

    // Step 10: Build VersionedTransaction
    const messageV0 = new TransactionMessage({
      payerKey: userWallet,
      recentBlockhash: blockhash,
      instructions: atomicInstructions
    }).compileToV0Message(lookupTableAccounts);

    const versionedTx = new VersionedTransaction(messageV0);

    // Step 11: Check transaction size
    const serialized = versionedTx.serialize();
    const serializedSize = serialized.length;
    const maxSize = 1232; // Solana's maximum transaction size

    if (serializedSize > maxSize) {
      throw new Error(`Transaction too large: ${serializedSize} bytes (max: ${maxSize})`);
    }

    logger.success('AtomicTxBuilder', `✅ Transaction built successfully: ${serializedSize} bytes`);

    return {
      transaction: versionedTx,
      metadata: {
        instructionCount: atomicInstructions.length,
        lookupTableCount: lookupTableAccounts.length,
        serializedSize,
        lastValidBlockHeight,
        expectedProfit: params.expectedProfit || 0,
        flashLoanAmount,
        repaymentAmount: repayAmount.toString()
      }
    };

  } catch (error) {
    logger.error('AtomicTxBuilder', `❌ Transaction building failed: ${error.message}`);
    throw error;
  }
}

module.exports = {
  buildAtomicArbitrageTransaction,
  createJitoTipInstruction
};
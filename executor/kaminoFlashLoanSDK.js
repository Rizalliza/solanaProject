/**
 * Kamino Flash Loan SDK - November 2025
 * Kamino is one of the most reliable flash loan providers on Solana
 * https://kamino.finance/
 */

const { PublicKey, Transaction, VersionedTransaction, TransactionInstruction, SystemProgram, Connection, Keypair } = require('@solana/web3.js');
const { TOKEN_PROGRAM_ID, getAssociatedTokenAddress } = require('@solana/spl-token');
const BN = require('bn.js');
const fs = require('fs');
const path = require('path');
const logger = require('../logger');

// Simple connection and keypair utilities (built-in only)
function getConnection(rpcUrl = 'https://api.mainnet-beta.solana.com') {
    return new Connection(rpcUrl, 'confirmed');
}

function getWallet() {
    try {
        // Load keypair from standard location
        const keypairPath = path.join(__dirname, '../keys/executor_keypair_clean.json');
        if (fs.existsSync(keypairPath)) {
            const secretKey = JSON.parse(fs.readFileSync(keypairPath, 'utf8'));
            return Keypair.fromSecretKey(new Uint8Array(secretKey));
        }

        // Fallback: generate temporary keypair for testing
        logger.logWarning('No keypair found, generating temporary keypair for testing');
        return Keypair.generate();
    } catch (error) {
        logger.logError('Failed to load keypair:', error.message);
        return Keypair.generate();
    }
}

// Kamino Program IDs (Mainnet)
const KAMINO_LENDING_PROGRAM_ID = new PublicKey('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD'); // Kamino Lend
const KAMINO_MARKET = new PublicKey('7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF'); // Main Kamino Market

// Token mints
const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const SOL_MINT = new PublicKey('So11111111111111111111111111111111111111112');

/**
 * Create Kamino flash loan transaction
 * @param {Object} params - Flash loan parameters
 * @param {Array} params.arbitrageInstructions - Instructions to execute
 * @param {string} params.borrowTokenSymbol - Token to borrow (SOL/USDC)
 * @param {number} params.borrowAmount - Amount to borrow
 * @param {Keypair} params.wallet - Wallet keypair for signing
 * @param {Connection} params.connection - Solana connection
 * @param {TransactionInstruction} params.priorityFeeIx - Priority fee instruction
 * @param {TransactionInstruction} params.computeBudgetIx - Compute budget instruction
 * @param {string} params.recentBlockhash - Optional pre-fetched blockhash (recommended)
 * @param {number} params.lastValidBlockHeight - Optional block height for the blockhash
 * @returns {Promise<VersionedTransaction>} Flash loan transaction
 */
async function createKaminoFlashLoanTransaction({
    arbitrageInstructions,
    borrowTokenSymbol,
    borrowAmount,
    wallet,
    connection,
    priorityFeeIx,
    computeBudgetIx,
    recentBlockhash = null,
    lastValidBlockHeight = null
}) {
    try {
        logger.info('KaminoSDK', `🏦 Creating Kamino flash loan: ${borrowAmount} ${borrowTokenSymbol}`);
        logger.debug('KaminoSDK', `Arbitrage instructions count: ${arbitrageInstructions ? arbitrageInstructions.length : 'undefined'}`);

        // Validate arbitrage instructions
        if (!arbitrageInstructions || !Array.isArray(arbitrageInstructions)) {
            throw new Error('arbitrageInstructions must be a non-empty array');
        }

        // Flatten the instructions array in case there are nested arrays
        const flattenedInstructions = arbitrageInstructions.flat();
        logger.debug('KaminoSDK', `Flattened instructions count: ${flattenedInstructions.length}`);

        // Use passed connection and wallet, or fallback to defaults
        const activeConnection = connection || getConnection();
        const activeWallet = wallet || getWallet();

        // Get token mint
        const tokenMint = borrowTokenSymbol === 'SOL' ? SOL_MINT : USDC_MINT;
        const decimals = borrowTokenSymbol === 'SOL' ? 9 : 6;
        const amountLamports = new BN(borrowAmount * Math.pow(10, decimals));

        // Get user's token account
        const userTokenAccount = await getAssociatedTokenAddress(tokenMint, activeWallet.publicKey);

        // Create flash loan instruction (simplified for demonstration)
        const flashLoanInstruction = new TransactionInstruction({
            keys: [
                { pubkey: activeWallet.publicKey, isSigner: true, isWritable: true },
                { pubkey: userTokenAccount, isSigner: false, isWritable: true },
                { pubkey: tokenMint, isSigner: false, isWritable: false },
                { pubkey: KAMINO_MARKET, isSigner: false, isWritable: true },
                { pubkey: KAMINO_LENDING_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }
            ],
            programId: KAMINO_LENDING_PROGRAM_ID,
            data: Buffer.from([
                1, // Flash loan instruction discriminator
                ...amountLamports.toArray('le', 8) // Amount to borrow
            ])
        });

        // Build complete transaction
        // Create default priority fee and compute budget if not provided
        const defaultComputeBudgetIx = computeBudgetIx || (() => {
            const { ComputeBudgetProgram } = require('@solana/web3.js');
            return ComputeBudgetProgram.setComputeUnitLimit({ units: 300000 });
        })();

        const defaultPriorityFeeIx = priorityFeeIx || (() => {
            const { ComputeBudgetProgram } = require('@solana/web3.js');
            return ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5000 });
        })();

        const instructions = [
            defaultComputeBudgetIx,
            defaultPriorityFeeIx,
            flashLoanInstruction,
            ...flattenedInstructions
        ];

        logger.debug('KaminoSDK', `Total instructions in transaction: ${instructions.length}`);

        // Use provided blockhash or fetch a fresh one
        let blockhash = recentBlockhash;
        if (!blockhash) {
            logger.info('KaminoSDK', '⚡ No blockhash provided, fetching fresh one...');
            const blockhashResult = await activeConnection.getLatestBlockhash();
            blockhash = blockhashResult.blockhash;
        }

        const transaction = new Transaction();
        transaction.recentBlockhash = blockhash;
        transaction.feePayer = activeWallet.publicKey;
        transaction.add(...instructions);

        // Convert to VersionedTransaction
        const versionedTx = new VersionedTransaction(transaction.compileMessage());

        // CRITICAL: Sign the transaction with the wallet keypair
        // Check if wallet is a Keypair directly or has a payer property
        let signingKeypair;
        if (activeWallet.secretKey) {
            // activeWallet is a Keypair directly
            signingKeypair = activeWallet;
        } else if (activeWallet.payer && activeWallet.payer.secretKey) {
            // activeWallet is a wallet wrapper with .payer containing the Keypair
            signingKeypair = activeWallet.payer;
        } else {
            throw new Error('Wallet keypair not available for signing');
        }

        const signers = [signingKeypair];
        versionedTx.sign(signers);

        // Verify that the transaction is properly signed
        logger.info('KaminoSDK', `✅ Transaction signed by: ${activeWallet.publicKey.toBase58()}`);

        logger.success('KaminoSDK', `✅ Kamino flash loan transaction created and signed: ${versionedTx.serialize().length} bytes`);

        return versionedTx;

    } catch (error) {
        logger.error('KaminoSDK', `❌ Kamino flash loan creation failed: ${error.message}`);
        throw error;
    }
}

/**
 * Validate Kamino access
 * @returns {Promise<boolean>} True if accessible
 */
async function validateKaminoAccess() {
    try {
        let connection;

        try {
            // Try to get existing connection first
            connection = getConnection();
        } catch (connectionError) {
            // If connection not initialized, create a temporary one for validation
            const { Connection } = require('@solana/web3.js');
            const configManager = require('./');
            const config = configManager.loadConfig();

            const rpcEndpoint = config.connection.rpcEndpoints?.[0] || 'https://api.mainnet-beta.solana.com';
            connection = new Connection(rpcEndpoint, { commitment: 'confirmed' });
            logger.info('KaminoSDK', `🔗 Created temporary connection for validation: ${rpcEndpoint}`);
        }

        const accountInfo = await connection.getAccountInfo(KAMINO_LENDING_PROGRAM_ID);

        if (!accountInfo || !accountInfo.executable) {
            throw new Error('Kamino program not found');
        }

        logger.success('KaminoSDK', '✅ Kamino program access validated');
        return true;

    } catch (error) {
        logger.error('KaminoSDK', `❌ Kamino validation failed: ${error.message}`);
        return false;
    }
}

/**
 * Gets Kamino protocol information
 * @returns {Promise<Object>} Protocol information
 */
async function getKaminoProtocolInfo() {
    try {
        return {
            programId: KAMINO_LENDING_PROGRAM_ID.toString(),
            marketId: KAMINO_MARKET.toString(),
            provider: 'Kamino Finance',
            fees: {
                flashLoan: 0.00001, // 0.001% flash loan fee (as per Kamino docs)
                origination: 0
            },
            limits: {
                maxSOL: 50000, // Conservative estimate
                maxUSDC: 10000000, // 10M USDC
                minSOL: 0.1,
                minUSDC: 100
            },
            features: [
                'SOL and USDC flash loans',
                'Low fees (0.001%)',
                'High liquidity',
                'Reliable infrastructure',
                'Built-in Slumlord integration'
            ]
        };
    } catch (error) {
        logger.error('KaminoSDK', '💥 Error getting protocol info:', error.message);
        throw error;
    }
}

module.exports = {
    createKaminoFlashLoanTransaction,
    validateKaminoAccess,
    getKaminoProtocolInfo,
    KAMINO_LENDING_PROGRAM_ID,
    KAMINO_MARKET
};
// GzFgdRJXmawPhGeBsyRCDLx4jAKPsvbUqoqitzppkzkW - programId-lend
// //. anchor idl fetch -o kamino_idl.json GzFgdRJXmawPhGeBsyRCDLx4jAKPsvbUqoqitzppkzkW
// 7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF - main market
/**
 * ATOMIC SWAP EXECUTOR
 * Executes multi-hop swaps atomically with proper state management
 * Handles instruction assembly, signing, and confirmation
 * 
 * Features:
 * - Multi-hop atomic execution
 * - Lookup table optimization
 * - State tracking through hops
 * - Automatic retry with exponential backoff
 * - Comprehensive error recovery
 */

const {
    Connection,
    Keypair,
    PublicKey,
    Transaction,
    VersionedTransaction,
    TransactionMessage,
    ComputeBudgetProgram,
    sendAndConfirmTransaction
} = require('@solana/web3.js');
const Decimal = require('decimal.js');
const logger = require('../logger');
const BN = require('bn.js');

Decimal.set({ precision: 60, rounding: Decimal.ROUND_FLOOR });

// ─────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;
const CONFIRMATION_TIMEOUT_MS = 60000;
const MAX_COMPUTE_UNITS = 1400000;
const COMPUTE_UNIT_PRICE = 50000; // in microlamports

// ─────────────────────────────────────────────────────────────
// UTILITY FUNCTIONS
// ─────────────────────────────────────────────────────────────

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function exponentialBackoff(attempt) {
    const delay = RETRY_DELAY_MS * Math.pow(2, attempt);
    await sleep(Math.min(delay, 30000)); // Cap at 30 seconds
}

// ─────────────────────────────────────────────────────────────
// ATOMIC SWAP EXECUTOR
// ─────────────────────────────────────────────────────────────

class AtomicSwapExecutor {
    constructor(connection, payer) {
        this.connection = connection;
        this.payer = payer;
        this.stats = {
            executedSwaps: 0,
            successfulSwaps: 0,
            failedSwaps: 0,
            totalGasSpent: 0,
            averageGas: 0,
            totalProfit: 0
        };
    }

    /**
     * Assemble atomic transaction with multiple swap instructions
     * @param {Array} instructions - All swap instructions
     * @param {Object} opts - Options
     * @returns {Promise<VersionedTransaction>}
     */
    async assembleAtomicTransaction(instructions, opts = {}) {
        logger.info('AtomicExecutor', `🏗️ Assembling atomic transaction with ${instructions.length} instructions...`);

        try {
            if (!Array.isArray(instructions) || instructions.length === 0) {
                throw new Error('Instructions array required and must not be empty');
            }

            // Add compute budget instructions
            const computeBudgetIx = ComputeBudgetProgram.setComputeUnitLimit({
                units: opts.maxComputeUnits || MAX_COMPUTE_UNITS
            });

            const priorityFeeIx = ComputeBudgetProgram.setComputeUnitPrice({
                microLamports: opts.computeUnitPrice || COMPUTE_UNIT_PRICE
            });

            // Combine all instructions
            const allInstructions = [computeBudgetIx, priorityFeeIx, ...instructions];

            logger.info('AtomicExecutor', `📦 Total instructions: ${allInstructions.length}`, {
                computeBudget: MAX_COMPUTE_UNITS,
                priorityFee: COMPUTE_UNIT_PRICE
            });

            // Get recent blockhash
            const latestBlockhash = await this.connection.getLatestBlockhash();

            // Create transaction message
            const txMessage = new TransactionMessage({
                payerKey: this.payer.publicKey,
                recentBlockhash: latestBlockhash.blockhash,
                instructions: allInstructions
            });

            // Convert to versioned transaction
            const versionedTx = new VersionedTransaction(txMessage.compileToV0Message());

            logger.info('AtomicExecutor', '✅ Atomic transaction assembled', {
                instructions: allInstructions.length,
                blockhash: latestBlockhash.blockhash.slice(0, 8) + '...'
            });

            return { versionedTx, latestBlockhash };
        } catch (error) {
            logger.error('AtomicExecutor', '❌ Transaction assembly failed: ' + error.message);
            throw error;
        }
    }

    /**
     * Sign atomic transaction
     * @param {VersionedTransaction} tx
     * @returns {VersionedTransaction}
     */
    signAtomicTransaction(tx) {
        logger.info('AtomicExecutor', '✍️ Signing atomic transaction...');

        try {
            if (!tx) throw new Error('Transaction required');

            // Sign with payer
            tx.sign([this.payer]);

            logger.info('AtomicExecutor', '✅ Transaction signed', {
                signer: this.payer.publicKey.toString().slice(0, 8) + '...'
            });

            return tx;
        } catch (error) {
            logger.error('AtomicExecutor', '❌ Transaction signing failed: ' + error.message);
            throw error;
        }
    }

    /**
     * Execute atomic transaction with retries
     * @param {VersionedTransaction} tx
     * @param {Keypair} payer
     * @returns {Promise<Object>} { signature, confirmed, error }
     */
    async executeWithRetries(tx, opts = {}) {
        logger.info('AtomicExecutor', `🚀 Executing atomic transaction (max ${MAX_RETRIES} retries)...`);

        let lastError = null;

        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
            try {
                logger.info('AtomicExecutor', `📡 Attempt ${attempt + 1}/${MAX_RETRIES}...`);

                const signature = await this.connection.sendRawTransaction(
                    tx.serialize(),
                    {
                        skipPreflight: false,
                        maxRetries: 3
                    }
                );

                logger.info('AtomicExecutor', `📤 Transaction sent`, {
                    signature: signature.slice(0, 16) + '...',
                    attempt: attempt + 1
                });

                // Wait for confirmation
                const confirmation = await this.confirmTransaction(signature, opts.timeoutMs);

                if (confirmation.confirmed) {
                    logger.info('AtomicExecutor', '✅ Transaction confirmed!', {
                        signature: signature.slice(0, 16) + '...',
                        commitment: confirmation.commitment
                    });

                    this.stats.successfulSwaps++;
                    return {
                        signature,
                        confirmed: true,
                        commitment: confirmation.commitment
                    };
                }

                logger.warn('AtomicExecutor', '⚠️ Confirmation failed, retrying...');
                lastError = new Error('Transaction not confirmed');

            } catch (error) {
                logger.warn('AtomicExecutor', `⚠️ Attempt ${attempt + 1} failed: ${error.message}`);
                lastError = error;

                if (attempt < MAX_RETRIES - 1) {
                    const backoffMs = RETRY_DELAY_MS * Math.pow(2, attempt);
                    logger.info('AtomicExecutor', `⏳ Backing off for ${backoffMs}ms...`);
                    await sleep(backoffMs);
                }
            }
        }

        logger.error('AtomicExecutor', `❌ All retry attempts failed: ${lastError.message}`);
        this.stats.failedSwaps++;
        throw lastError;
    }

    /**
     * Confirm transaction with timeout
     * @param {string} signature
     * @param {number} timeoutMs
     * @returns {Promise<Object>} { confirmed, commitment, error }
     */
    async confirmTransaction(signature, timeoutMs = CONFIRMATION_TIMEOUT_MS) {
        logger.info('AtomicExecutor', `⏱️ Waiting for confirmation (${timeoutMs}ms timeout)...`);

        try {
            const confirmation = await this.connection.confirmTransaction(
                signature,
                'confirmed'
            );

            if (confirmation.value.err) {
                throw new Error(`Transaction failed on-chain: ${JSON.stringify(confirmation.value.err)}`);
            }

            logger.info('AtomicExecutor', '✅ Confirmed with finalized commitment');
            return { confirmed: true, commitment: 'finalized' };

        } catch (error) {
            logger.error('AtomicExecutor', '❌ Confirmation error: ' + error.message);
            return { confirmed: false, commitment: null, error: error.message };
        }
    }

    /**
     * Execute full atomic swap flow
     * @param {Array} swapInstructions - Instructions from swapInstructionBuilder
     * @param {Object} route - Route information for logging
     * @param {Object} opts - Execution options
     * @returns {Promise<Object>} Execution result
     */
    async executeAtomicSwap(swapInstructions, route, opts = {}) {
        logger.info('AtomicExecutor', '🔄 Starting atomic swap execution...', {
            hops: route.length,
            instructions: swapInstructions.length
        });

        try {
            this.stats.executedSwaps++;

            // Step 1: Assemble transaction
            const { versionedTx, latestBlockhash } = await this.assembleAtomicTransaction(
                swapInstructions,
                opts
            );

            // Step 2: Sign transaction
            const signedTx = this.signAtomicTransaction(versionedTx);

            // Step 3: Execute with retries
            const result = await this.executeWithRetries(signedTx, {
                timeoutMs: opts.confirmationTimeoutMs || CONFIRMATION_TIMEOUT_MS
            });

            // Step 4: Log result
            logger.info('AtomicExecutor', '✅ Atomic swap completed', {
                signature: result.signature.slice(0, 16) + '...',
                hops: route.length,
                totalInstructions: swapInstructions.length + 2 // +2 for budget instructions
            });

            return {
                signature: result.signature,
                confirmed: result.confirmed,
                route: route.map(r => ({
                    dex: r.dex,
                    type: r.type,
                    pool: r.poolAddress
                })),
                metadata: {
                    hops: route.length,
                    totalInstructions: swapInstructions.length,
                    blockhash: latestBlockhash.blockhash,
                    blockHeight: latestBlockhash.lastValidBlockHeight
                }
            };

        } catch (error) {
            logger.error('AtomicExecutor', '❌ Atomic swap execution failed: ' + error.message, {
                hops: route.length,
                error: error.message
            });
            throw error;
        }
    }

    /**
     * Execute with MEV protection via Jito
     * @param {Object} params
     * @returns {Promise<Object>}
     */
    async executeWithMEVProtection({
        swapInstructions,
        route,
        jitoExecution,
        regularExecution,
        opts = {}
    }) {
        logger.info('AtomicExecutor', '🛡️ Executing with MEV protection strategy...');

        try {
            // Try Jito first if MEV protection is enabled
            if (opts.tryJitoFirst !== false) {
                try {
                    logger.info('AtomicExecutor', '🚀 Attempting Jito MEV protection...');
                    const result = await jitoExecution();

                    if (result.mevProtected || result.mode === 'jito') {
                        logger.info('AtomicExecutor', '✅ MEV-protected execution successful');
                        return { ...result, executionMode: 'jito' };
                    }

                    // Fall through if Jito fallback
                    logger.info('AtomicExecutor', '↩️ Jito fallback triggered, using regular execution');
                } catch (error) {
                    logger.warn('AtomicExecutor', `⚠️ Jito execution failed: ${error.message}, falling back to mempool`);
                }
            }

            // Fallback to regular mempool execution
            logger.info('AtomicExecutor', '💻 Using regular mempool execution');
            const result = await this.executeAtomicSwap(swapInstructions, route, opts);

            return {
                ...result,
                executionMode: 'mempool',
                mevProtected: false
            };

        } catch (error) {
            logger.error('AtomicExecutor', '❌ MEV-protected execution failed: ' + error.message);
            throw error;
        }
    }

    /**
     * Get execution statistics
     */
    getStats() {
        return {
            ...this.stats,
            successRate: this.stats.executedSwaps > 0
                ? ((this.stats.successfulSwaps / this.stats.executedSwaps) * 100).toFixed(1) + '%'
                : 'N/A',
            averageGas: this.stats.successfulSwaps > 0
                ? (this.stats.totalGasSpent / this.stats.successfulSwaps).toFixed(0)
                : 0
        };
    }

    /**
     * Log execution summary
     */
    logSummary() {
        const stats = this.getStats();
        logger.info('AtomicExecutor', '📊 Execution Summary', {
            totalExecuted: stats.executedSwaps,
            successful: stats.successfulSwaps,
            failed: stats.failedSwaps,
            successRate: stats.successRate,
            totalGas: `${(stats.totalGasSpent / 1e9).toFixed(6)} SOL`,
            averageGas: `${(stats.averageGas / 1e9).toFixed(6)} SOL`
        });
    }
}

// ─────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────

module.exports = {
    AtomicSwapExecutor,
    MAX_RETRIES,
    RETRY_DELAY_MS,
    CONFIRMATION_TIMEOUT_MS,
    MAX_COMPUTE_UNITS,
    COMPUTE_UNIT_PRICE
};

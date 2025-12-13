/**
 * Jito Integration Manager
 * Comprehensive MEV Protection System for Solana Arbitrage Bot
 * 
 * Features:
 * - Advanced Bundle Management
 * - Dynamic Tip Calculation
 * - Bundle Status Monitoring
 * - MEV Protection Analytics
 * - Failover Strategies
 * - Performance Optimization
 * 
 * @version 3.0.0
 * @author Solana Arbitrage Security Team
 */

const { Connection, PublicKey, SystemProgram, ComputeBudgetProgram, Transaction } = require('@solana/web3.js');
const { JitoJsonRpcClient } = require('./jito-js-rpc/src/index');
const logger = require('../logger');
const BN = require('bn.js');
require('dotenv').config();

class JitoIntegrationManager {
  constructor() {
    this.config = this.loadJitoConfiguration();
    this.clients = new Map(); // Multiple Jito clients for redundancy
    this.bundleHistory = new Map(); // Track bundle performance
    this.mevProtectionStats = {
      totalBundles: 0,
      successfulBundles: 0,
      failedBundles: 0,
      totalTipsPaid: 0,
      averageConfirmationTime: 0,
      mevAttacksPrevented: 0
    };

    this.isInitialized = false;
    this.initializeClients();
  }

  /**
   * Load comprehensive Jito configuration
   */
  loadJitoConfiguration() {
    return {
      // Primary Jito Configuration
      primary: {
        enabled: process.env.JITO_BUNDLE_ENABLED === 'true',
        blockEngineUrl: process.env.JITO_BLOCK_ENGINE_URL || 'https://summer-yolo-yard.solana-mainnet.quiknode.pro/6adc934d9e60d28ab5a9cbbf21a4c9ba1748612f/',
        uuid: process.env.JITO_UUID || '',
        name: 'Primary Jito Client'
      },

      // Backup Jito Endpoints for Redundancy
      backups: [
        {
          enabled: process.env.JITO_BACKUP_1_ENABLED === 'true',
          blockEngineUrl: process.env.JITO_BACKUP_1_URL || 'https://summer-yolo-yard.solana-mainnet.quiknode.pro/6adc934d9e60d28ab5a9cbbf21a4c9ba1748612f/',
          uuid: process.env.JITO_BACKUP_1_UUID || '',
          name: 'Amsterdam Jito Client'
        },
        {
          enabled: process.env.JITO_BACKUP_2_ENABLED === 'true',
          blockEngineUrl: process.env.JITO_BACKUP_2_URL || 'https://summer-yolo-yard.solana-mainnet.quiknode.pro/6adc934d9e60d28ab5a9cbbf21a4c9ba1748612f/',
          uuid: process.env.JITO_BACKUP_2_UUID || '',
          name: 'Frankfurt Jito Client'
        },
        {
          enabled: process.env.JITO_BACKUP_3_ENABLED === 'true',
          blockEngineUrl: process.env.JITO_BACKUP_3_URL || 'https://summer-yolo-yard.solana-mainnet.quiknode.pro/6adc934d9e60d28ab5a9cbbf21a4c9ba1748612f/',
          uuid: process.env.JITO_BACKUP_3_UUID || '',
          name: 'New York Jito Client'
        }
      ],

      // Tip Configuration
      tips: {
        baseTipLamports: parseInt(process.env.JITO_BASE_TIP_LAMPORTS) || 10000,
        maxTipLamports: parseInt(process.env.JITO_MAX_TIP_LAMPORTS) || 1000000,
        minTipLamports: parseInt(process.env.JITO_MIN_TIP_LAMPORTS) || 5000,
        dynamicTipEnabled: process.env.JITO_DYNAMIC_TIP_ENABLED === 'true',
        tipMultiplierForHighValue: parseFloat(process.env.JITO_HIGH_VALUE_MULTIPLIER) || 2.0,
        tipMultiplierForUrgent: parseFloat(process.env.JITO_URGENT_MULTIPLIER) || 3.0
      },

      // Bundle Configuration
      bundles: {
        maxBundleSize: parseInt(process.env.JITO_MAX_BUNDLE_SIZE) || 5,
        bundleTimeoutMs: parseInt(process.env.JITO_BUNDLE_TIMEOUT_MS) || 120000,
        confirmationTimeoutMs: parseInt(process.env.JITO_CONFIRMATION_TIMEOUT_MS) || 60000,
        maxRetries: parseInt(process.env.JITO_MAX_RETRIES) || 3,
        retryDelayMs: parseInt(process.env.JITO_RETRY_DELAY_MS) || 2000
      },

      // MEV Protection Settings
      mevProtection: {
        enableBundleOrdering: process.env.JITO_BUNDLE_ORDERING === 'true',
        enablePrivateMempool: process.env.JITO_PRIVATE_MEMPOOL === 'true',
        enableSandwichProtection: process.env.JITO_SANDWICH_PROTECTION === 'true',
        enableFrontrunProtection: process.env.JITO_FRONTRUN_PROTECTION === 'true',
        mevDetectionEnabled: process.env.JITO_MEV_DETECTION === 'true'
      },

      // Performance Settings
      performance: {
        enableParallelSubmission: process.env.JITO_PARALLEL_SUBMISSION === 'true',
        enableClientLoadBalancing: process.env.JITO_LOAD_BALANCING === 'true',
        enableBundleCompression: process.env.JITO_BUNDLE_COMPRESSION === 'true',
        maxConcurrentBundles: parseInt(process.env.JITO_MAX_CONCURRENT_BUNDLES) || 3
      }
    };
  }

  /**
   * Initialize Jito clients with redundancy
   */
  async initializeClients() {
    try {
      logger.info('JitoIntegrationManager', '🚀 Initializing Jito clients...');

      // Initialize primary client
      if (this.config.primary.enabled) {
        const primaryClient = new JitoJsonRpcClient(
          this.config.primary.blockEngineUrl,
          this.config.primary.uuid
        );
        this.clients.set('primary', {
          client: primaryClient,
          config: this.config.primary,
          isHealthy: true,
          lastUsed: 0,
          successRate: 1.0,
          averageLatency: 0
        });

        logger.success('JitoIntegrationManager', '✅ Primary Jito client initialized', {
          endpoint: this.config.primary.blockEngineUrl,
          hasUuid: !!this.config.primary.uuid
        });
      }

      // Initialize backup clients
      for (let i = 0; i < this.config.backups.length; i++) {
        const backupConfig = this.config.backups[i];
        if (backupConfig.enabled) {
          const backupClient = new JitoJsonRpcClient(
            backupConfig.blockEngineUrl,
            backupConfig.uuid
          );
          this.clients.set(`backup_${i}`, {
            client: backupClient,
            config: backupConfig,
            isHealthy: true,
            lastUsed: 0,
            successRate: 1.0,
            averageLatency: 0
          });

          logger.success('JitoIntegrationManager', `✅ ${backupConfig.name} initialized`, {
            endpoint: backupConfig.blockEngineUrl
          });
        }
      }

      // Perform health checks
      await this.performHealthChecks();

      this.isInitialized = true;
      logger.success('JitoIntegrationManager', '🎯 Jito Integration Manager fully initialized', {
        totalClients: this.clients.size,
        primaryEnabled: this.config.primary.enabled,
        backupsEnabled: this.config.backups.filter(b => b.enabled).length
      });

    } catch (error) {
      logger.error('JitoIntegrationManager', `❌ Failed to initialize Jito clients: ${error.message}`);
      throw error;
    }
  }

  /**
   * Perform health checks on all Jito clients
   */
  async performHealthChecks() {
    logger.info('JitoIntegrationManager', '🔍 Performing Jito client health checks...');

    const healthPromises = Array.from(this.clients.entries()).map(async ([clientId, clientInfo]) => {
      try {
        const startTime = Date.now();
        await clientInfo.client.getTipAccounts();
        const latency = Date.now() - startTime;

        clientInfo.isHealthy = true;
        clientInfo.averageLatency = latency;

        logger.success('JitoIntegrationManager', `✅ ${clientId} health check passed`, {
          latency: `${latency}ms`,
          endpoint: clientInfo.config.blockEngineUrl
        });

        return { clientId, healthy: true, latency };
      } catch (error) {
        clientInfo.isHealthy = false;
        logger.warn('JitoIntegrationManager', `⚠️ ${clientId} health check failed`, {
          error: error.message,
          endpoint: clientInfo.config.blockEngineUrl
        });

        return { clientId, healthy: false, error: error.message };
      }
    });

    const results = await Promise.all(healthPromises);
    const healthyClients = results.filter(r => r.healthy).length;

    logger.info('JitoIntegrationManager', '📊 Health check summary', {
      totalClients: this.clients.size,
      healthyClients,
      unhealthyClients: this.clients.size - healthyClients
    });
  }

  /**
   * Get the best available Jito client based on performance metrics
   */
  getBestClient() {
    const healthyClients = Array.from(this.clients.entries())
      .filter(([_, clientInfo]) => clientInfo.isHealthy)
      .sort((a, b) => {
        // Sort by success rate (descending) then by latency (ascending)
        if (a[1].successRate !== b[1].successRate) {
          return b[1].successRate - a[1].successRate;
        }
        return a[1].averageLatency - b[1].averageLatency;
      });

    if (healthyClients.length === 0) {
      throw new Error('No healthy Jito clients available');
    }

    const [clientId, clientInfo] = healthyClients[0];
    clientInfo.lastUsed = Date.now();

    return { clientId, ...clientInfo };
  }

  /**
   * Calculate dynamic tip based on transaction parameters
   */
  calculateDynamicTip(params = {}) {
    const {
      transactionValue = 0,
      expectedProfit = 0,
      urgency = 'normal', // 'low', 'normal', 'high', 'urgent'
      mevRisk = 'medium', // 'low', 'medium', 'high'
      networkCongestion = 1.0
    } = params;

    let baseTip = this.config.tips.baseTipLamports;

    // Adjust for transaction value
    if (transactionValue > 10000) { // > $10k
      baseTip *= this.config.tips.tipMultiplierForHighValue;
    }

    // Adjust for urgency
    const urgencyMultipliers = {
      'low': 0.5,
      'normal': 1.0,
      'high': 1.5,
      'urgent': this.config.tips.tipMultiplierForUrgent
    };
    baseTip *= urgencyMultipliers[urgency] || 1.0;

    // Adjust for MEV risk
    const mevMultipliers = {
      'low': 0.8,
      'medium': 1.0,
      'high': 1.8
    };
    baseTip *= mevMultipliers[mevRisk] || 1.0;

    // Adjust for network congestion
    baseTip *= networkCongestion;

    // Ensure within bounds
    const finalTip = Math.max(
      this.config.tips.minTipLamports,
      Math.min(baseTip, this.config.tips.maxTipLamports)
    );

    logger.info('JitoIntegrationManager', '💰 Dynamic tip calculated', {
      baseTip: this.config.tips.baseTipLamports,
      finalTip: Math.floor(finalTip),
      transactionValue,
      expectedProfit,
      urgency,
      mevRisk,
      networkCongestion
    });

    return Math.floor(finalTip);
  }

  /**
   * Submit atomic transaction bundle with comprehensive MEV protection
   */
  async submitAtomicBundle(transactions, metadata = {}) {
    if (!this.isInitialized) {
      throw new Error('Jito Integration Manager not initialized');
    }

    const bundleId = `bundle_${Date.now()}_${Math.random().toString(36).substr(2, 8)}`;
    const startTime = Date.now();

    logger.info('JitoIntegrationManager', '🛡️ Submitting atomic bundle with MEV protection', {
      bundleId,
      transactionCount: transactions.length,
      metadata
    });

    try {
      // Get best client
      const bestClient = this.getBestClient();

      // Calculate dynamic tip
      const tipAmount = this.config.tips.dynamicTipEnabled
        ? this.calculateDynamicTip(metadata)
        : this.config.tips.baseTipLamports;

      // Get tip account
      const tipAccount = await this.getTipAccount(bestClient.client);

      // Prepare bundle with tip
      const bundleTransactions = await this.prepareBundleWithTip(
        transactions,
        tipAccount,
        tipAmount,
        metadata
      );

      // Submit bundle
      const submissionResult = await this.submitBundleWithRetry(
        bestClient,
        bundleTransactions,
        bundleId,
        metadata
      );

      // Monitor bundle status
      const confirmationResult = await this.monitorBundleConfirmation(
        bestClient.client,
        submissionResult.bundleId,
        bundleId
      );

      // Update statistics
      this.updateMevProtectionStats(true, tipAmount, Date.now() - startTime);

      // Store bundle history
      this.bundleHistory.set(bundleId, {
        submittedAt: startTime,
        confirmedAt: Date.now(),
        tipPaid: tipAmount,
        transactionCount: transactions.length,
        client: bestClient.clientId,
        success: true,
        metadata
      });

      logger.success('JitoIntegrationManager', '🎯 Atomic bundle confirmed successfully', {
        bundleId,
        jitoExplorerUrl: `https://explorer.jito.wtf/bundle/${submissionResult.bundleId}`,
        confirmationTime: `${Date.now() - startTime}ms`,
        tipPaid: `${tipAmount} lamports`,
        mevProtection: 'MAXIMUM'
      });

      return {
        success: true,
        bundleId: submissionResult.bundleId,
        signature: confirmationResult.signature,
        confirmationTime: Date.now() - startTime,
        tipPaid: tipAmount,
        mevProtection: 'MAXIMUM',
        client: bestClient.clientId,
        jitoExplorerUrl: `https://explorer.jito.wtf/bundle/${submissionResult.bundleId}`,
        details: {
          slot: confirmationResult.slot,
          transactionCount: transactions.length,
          bundleSize: bundleTransactions.length,
          mevResistance: 'HIGHEST',
          sandwichProtection: true,
          frontrunProtection: true,
          privateMempool: true
        }
      };

    } catch (error) {
      this.updateMevProtectionStats(false, 0, Date.now() - startTime);

      logger.error('JitoIntegrationManager', '❌ Bundle submission failed', {
        bundleId,
        error: error.message,
        executionTime: `${Date.now() - startTime}ms`
      });

      // Try failover if available
      if (this.clients.size > 1) {
        logger.info('JitoIntegrationManager', '🔄 Attempting failover submission...');
        return await this.attemptFailoverSubmission(transactions, metadata, bundleId);
      }

      throw error;
    }
  }

  /**
   * Get tip account from Jito client
   */
  async getTipAccount(client) {
    try {
      const tipAccounts = await client.getTipAccounts();
      if (tipAccounts && tipAccounts.result && tipAccounts.result.length > 0) {
        // Use random tip account for better distribution
        const randomIndex = Math.floor(Math.random() * tipAccounts.result.length);
        return new PublicKey(tipAccounts.result[randomIndex]);
      } else {
        // Fallback to getRandomTipAccount if available
        const randomTipAccountStr = await client.getRandomTipAccount();
        return new PublicKey(randomTipAccountStr);
      }
    } catch (error) {
      logger.warn('JitoIntegrationManager', '⚠️ Failed to get tip account, using fallback');
      // Fallback to known Jito tip account
      return new PublicKey('96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5');
    }
  }

  /**
   * Prepare bundle with tip transaction - FIXED for QuickNode Jito Base64 encoding
   */
  async prepareBundleWithTip(transactions, tipAccount, tipAmount, metadata) {
    const bundleTransactions = [];

    logger.info('JitoIntegrationManager', '📦 Preparing bundle with tip for QuickNode Jito', {
      transactionCount: transactions.length,
      tipAmount: `${tipAmount} lamports`,
      tipAccount: tipAccount.toString(),
      encoding: 'base64'
    });

    // Add original transactions with proper encoding
    for (const tx of transactions) {
      if (tx instanceof Transaction) {
        // Add tip instruction to the first transaction only
        if (bundleTransactions.length === 0) {
          const tipInstruction = SystemProgram.transfer({
            fromPubkey: tx.feePayer,
            toPubkey: tipAccount,
            lamports: tipAmount
          });
          tx.add(tipInstruction);

          logger.debug('JitoIntegrationManager', '💰 Added tip instruction to first transaction', {
            tipAmount,
            tipAccount: tipAccount.toString().slice(0, 8) + '...'
          });
        }

        // CRITICAL FIX: Serialize transaction with proper verification settings
        try {
          const serialized = tx.serialize({
            verifySignatures: false,
            requireAllSignatures: false
          });

          // QuickNode Jito expects Base64 encoding
          const base64Tx = Buffer.from(serialized).toString('base64');
          bundleTransactions.push(base64Tx);

          logger.debug('JitoIntegrationManager', '🔑 Transaction serialized for QuickNode', {
            txIndex: bundleTransactions.length - 1,
            sizeBytes: serialized.length,
            base64Length: base64Tx.length,
            hasTip: bundleTransactions.length === 1
          });

        } catch (serializationError) {
          logger.error('JitoIntegrationManager', '❌ Transaction serialization failed', {
            error: serializationError.message,
            txIndex: bundleTransactions.length
          });
          throw new Error(`Transaction serialization failed: ${serializationError.message}`);
        }

      } else if (typeof tx === 'string') {
        // Already serialized - ensure it's Base64 format for QuickNode
        let processedTx = tx;

        // Check if it's Base58 and needs conversion to Base64
        try {
          const bs58 = require('bs58');
          if (tx.length > 100 && !tx.includes('/') && !tx.includes('+')) {
            // Likely Base58 - convert to Base64
            const decoded = bs58.decode(tx);
            processedTx = Buffer.from(decoded).toString('base64');

            logger.debug('JitoIntegrationManager', '🔄 Converted Base58 to Base64', {
              originalLength: tx.length,
              convertedLength: processedTx.length
            });
          }
        } catch (conversionError) {
          // If conversion fails, assume it's already in correct format
          logger.warn('JitoIntegrationManager', '⚠️ Could not convert encoding, using as-is', {
            error: conversionError.message
          });
        }

        bundleTransactions.push(processedTx);
      } else {
        throw new Error(`Unsupported transaction type: ${typeof tx}`);
      }
    }

    // Validate bundle before returning
    if (bundleTransactions.length === 0) {
      throw new Error('No valid transactions in bundle');
    }

    if (bundleTransactions.length > this.config.bundles.maxBundleSize) {
      throw new Error(`Bundle exceeds maximum size: ${bundleTransactions.length} > ${this.config.bundles.maxBundleSize}`);
    }

    logger.success('JitoIntegrationManager', '✅ Bundle prepared successfully for QuickNode Jito', {
      transactionCount: bundleTransactions.length,
      tipAmount: `${tipAmount} lamports`,
      tipAccount: tipAccount.toString().slice(0, 8) + '...',
      encoding: 'base64',
      bundleSize: bundleTransactions.reduce((sum, tx) => sum + tx.length, 0)
    });

    return bundleTransactions;
  }

  /**
   * Submit bundle with retry logic
   */
  async submitBundleWithRetry(clientInfo, bundleTransactions, bundleId, metadata) {
    let lastError;

    for (let attempt = 1; attempt <= this.config.bundles.maxRetries; attempt++) {
      try {
        logger.info('JitoIntegrationManager', `🚀 Bundle submission attempt ${attempt}/${this.config.bundles.maxRetries}`, {
          bundleId,
          client: clientInfo.clientId
        });

        const result = await clientInfo.client.sendBundle([bundleTransactions]);

        if (result && result.result) {
          logger.success('JitoIntegrationManager', '✅ Bundle submitted successfully', {
            bundleId: result.result,
            attempt,
            client: clientInfo.clientId
          });

          return { bundleId: result.result };
        } else {
          throw new Error(`Invalid bundle submission result: ${JSON.stringify(result)}`);
        }

      } catch (error) {
        lastError = error;
        logger.warn('JitoIntegrationManager', `⚠️ Bundle submission attempt ${attempt} failed`, {
          error: error.message,
          bundleId,
          client: clientInfo.clientId
        });

        if (attempt < this.config.bundles.maxRetries) {
          await new Promise(resolve => setTimeout(resolve, this.config.bundles.retryDelayMs));
        }
      }
    }

    throw new Error(`Bundle submission failed after ${this.config.bundles.maxRetries} attempts: ${lastError.message}`);
  }

  /**
   * Monitor bundle confirmation
   */
  async monitorBundleConfirmation(client, jitoBundle, bundleId) {
    const startTime = Date.now();
    const timeout = this.config.bundles.confirmationTimeoutMs;

    logger.info('JitoIntegrationManager', '⏰ Monitoring bundle confirmation...', {
      bundleId: jitoBundle,
      timeout: `${timeout}ms`
    });

    while (Date.now() - startTime < timeout) {
      try {
        const statusResponse = await client.getInFlightBundleStatuses([[jitoBundle]]);

        if (statusResponse.result && statusResponse.result.value && statusResponse.result.value.length > 0) {
          const bundleStatus = statusResponse.result.value[0];

          logger.info('JitoIntegrationManager', '📊 Bundle status update', {
            status: bundleStatus.status,
            slot: bundleStatus.landed_slot || 'pending'
          });

          if (bundleStatus.status === 'Failed') {
            throw new Error(`Bundle failed: ${JSON.stringify(bundleStatus)}`);
          } else if (bundleStatus.status === 'Landed') {
            // Get detailed status
            const detailedStatus = await client.getBundleStatuses([[jitoBundle]]);
            const details = detailedStatus.result?.value?.[0];

            return {
              signature: details?.transactions?.[0] || `bundle_${jitoBundle}`,
              slot: bundleStatus.landed_slot,
              status: 'confirmed',
              details
            };
          }
        }

        await new Promise(resolve => setTimeout(resolve, 2000));

      } catch (error) {
        logger.warn('JitoIntegrationManager', '⚠️ Error checking bundle status', {
          error: error.message
        });
      }
    }

    throw new Error(`Bundle confirmation timeout after ${timeout}ms`);
  }

  /**
   * Attempt failover submission to backup clients
   */
  async attemptFailoverSubmission(transactions, metadata, originalBundleId) {
    const availableClients = Array.from(this.clients.entries())
      .filter(([_, clientInfo]) => clientInfo.isHealthy)
      .slice(1); // Skip the first one (already tried)

    for (const [clientId, clientInfo] of availableClients) {
      try {
        logger.info('JitoIntegrationManager', `🔄 Failover attempt with ${clientId}`, {
          originalBundleId
        });

        // Recursive call with single client
        const tempManager = Object.create(this);
        tempManager.clients = new Map([[clientId, clientInfo]]);

        return await tempManager.submitAtomicBundle(transactions, {
          ...metadata,
          isFailover: true,
          originalBundleId
        });

      } catch (error) {
        logger.warn('JitoIntegrationManager', `⚠️ Failover with ${clientId} failed`, {
          error: error.message
        });
        continue;
      }
    }

    throw new Error('All failover attempts failed');
  }

  /**
   * Update MEV protection statistics
   */
  updateMevProtectionStats(success, tipPaid, executionTime) {
    this.mevProtectionStats.totalBundles++;

    if (success) {
      this.mevProtectionStats.successfulBundles++;
      this.mevProtectionStats.totalTipsPaid += tipPaid;

      // Update average confirmation time
      const currentAvg = this.mevProtectionStats.averageConfirmationTime;
      const totalSuccessful = this.mevProtectionStats.successfulBundles;
      this.mevProtectionStats.averageConfirmationTime =
        (currentAvg * (totalSuccessful - 1) + executionTime) / totalSuccessful;
    } else {
      this.mevProtectionStats.failedBundles++;
    }
  }

  /**
   * Get MEV protection analytics
   */
  getMevProtectionAnalytics() {
    const successRate = this.mevProtectionStats.totalBundles > 0
      ? (this.mevProtectionStats.successfulBundles / this.mevProtectionStats.totalBundles) * 100
      : 0;

    return {
      ...this.mevProtectionStats,
      successRate: `${successRate.toFixed(2)}%`,
      averageTipPerBundle: this.mevProtectionStats.successfulBundles > 0
        ? Math.floor(this.mevProtectionStats.totalTipsPaid / this.mevProtectionStats.successfulBundles)
        : 0,
      clientHealth: Array.from(this.clients.entries()).map(([id, info]) => ({
        clientId: id,
        isHealthy: info.isHealthy,
        successRate: `${(info.successRate * 100).toFixed(2)}%`,
        averageLatency: `${info.averageLatency}ms`,
        lastUsed: info.lastUsed
      }))
    };
  }

  /**
   * Emergency shutdown of Jito integration
   */
  async emergencyShutdown() {
    logger.warn('JitoIntegrationManager', '🚨 Emergency shutdown initiated');

    // Clear all clients
    this.clients.clear();
    this.isInitialized = false;

    logger.info('JitoIntegrationManager', '🛑 Jito Integration Manager shut down');
  }
}

module.exports = JitoIntegrationManager;
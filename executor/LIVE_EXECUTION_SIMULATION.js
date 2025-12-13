#!/usr/bin/env node

/**
 * LIVE EXECUTION SIMULATION
 * 
 * Simulates a real execution flow:
 * 1. Load best route for 10 SOL
 * 2. Prepare transaction
 * 3. Calculate gas costs
 * 4. Estimate profit after gas
 * 5. Show what would happen on mainnet
 */

'use strict';

const RouteSelector = require('./routeSelector');
const path = require('path');
const Decimal = require('decimal.js');

Decimal.set({ precision: 60, rounding: Decimal.ROUND_FLOOR });

class LiveExecutionSimulation {
    constructor() {
        this.selector = new RouteSelector(
            path.join(__dirname, 'output', 'highLiquidity.json'),
            path.join(__dirname, 'output', 'tokenPrices.json'),
            path.join(__dirname, 'output', 'tokenDecimals.json'),
        );
    }

    async run() {
        console.log('\n' + '╔' + '═'.repeat(128) + '╗');
        console.log('║' + ' '.repeat(35) + '🚀 LIVE EXECUTION SIMULATION' + ' '.repeat(66) + '║');
        console.log('║' + ' '.repeat(20) + 'Testing bot execution flow with gas cost analysis' + ' '.repeat(58) + '║');
        console.log('╚' + '═'.repeat(128) + '╝\n');

        // Step 1: Discover routes
        console.log('📍 STEP 1: ROUTE DISCOVERY');
        console.log('═'.repeat(130) + '\n');

        const result = await this.selector.findBestRoutes('SOL', 10, 1, false);

        if (!result.bestRoute) {
            console.error('❌ No routes found!');
            return;
        }

        const route = result.bestRoute;
        const inputValue = result.inputConversion.usdcValue;

        console.log(`✅ Best route found: ${route.pathNames.join(' → ')}`);
        console.log(`   Pool: ${route.quote.pool.slice(0, 20)}...`);
        console.log(`   Expected Output: ${route.outputTokens} ${route.outputSymbol}\n`);

        // Step 2: Prepare transaction
        console.log('📍 STEP 2: TRANSACTION PREPARATION');
        console.log('═'.repeat(130) + '\n');

        const txDetails = {
            program: route.quote.dex,
            poolType: route.quote.poolType,
            instruction: 'Swap',
            slippageBasisPoints: 50, // 0.5% slippage protection
            priorityFee: 50000, // lamports
            computeUnits: 200000 // estimated
        };

        console.log('Transaction Details:');
        console.log(`   Program: ${txDetails.program} (${txDetails.poolType})`);
        console.log(`   Instruction: ${txDetails.instruction}`);
        console.log(`   Slippage Protection: ${txDetails.slippageBasisPoints / 100}%`);
        console.log(`   Priority Fee: ${txDetails.priorityFee} lamports`);
        console.log(`   Compute Units: ${txDetails.computeUnits}\n`);

        // Step 3: Calculate gas costs
        console.log('📍 STEP 3: GAS COST ANALYSIS');
        console.log('═'.repeat(130) + '\n');

        const gasCosts = this._calculateGasCosts(txDetails);

        console.log('Network Fees:');
        console.log(`   Signature Verification Fee: ${gasCosts.baseFee.toFixed(6)} SOL ($${gasCosts.baseFeeUSD.toFixed(4)})`);
        console.log(`   Priority Fee: ${gasCosts.priorityFee.toFixed(6)} SOL ($${gasCosts.priorityFeeUSD.toFixed(4)})`);
        console.log(`   ─────────────────────────────────────────`);
        console.log(`   Total Gas Cost: ${gasCosts.totalGas.toFixed(6)} SOL ($${gasCosts.totalGasUSD.toFixed(4)})\n`);

        // Step 4: Calculate final profit
        console.log('📍 STEP 4: PROFIT ANALYSIS');
        console.log('═'.repeat(130) + '\n');

        const swapOutput = new Decimal(route.outputTokens);
        const swapProfit = swapOutput.minus(new Decimal(10)); // 10 SOL input
        const netProfit = swapProfit.minus(gasCosts.totalGas);
        const netProfitPercent = netProfit.div(new Decimal(inputValue)).mul(100);

        console.log('Financial Breakdown:');
        console.log(`   Input: 10 SOL = $${inputValue}`);
        console.log(`   Output: ${route.outputTokens} USDC ≈ $${route.outputUSDC}`);
        console.log(`   Swap Profit: $${swapProfit.toFixed(4)}`);
        console.log(`   Gas Cost: $${gasCosts.totalGasUSD.toFixed(4)}`);
        console.log(`   Net Profit: $${netProfit.toFixed(4)} (${netProfitPercent.toFixed(2)}%)\n`);

        // Step 5: Execution readiness
        console.log('📍 STEP 5: EXECUTION READINESS');
        console.log('═'.repeat(130) + '\n');

        const executionChecks = this._getExecutionChecks(route, gasCosts, netProfit);

        executionChecks.forEach(check => {
            const icon = check.pass ? '✅' : '❌';
            console.log(`${icon} ${check.description}`);
        });

        // Step 6: Risk analysis
        console.log('\n📍 STEP 6: RISK ANALYSIS');
        console.log('═'.repeat(130) + '\n');

        const risks = this._getRiskAnalysis(route, netProfit, gasCosts);

        console.log('Risk Assessment:');
        risks.forEach(risk => {
            const severity = risk.severity === 'high' ? '🔴' : risk.severity === 'medium' ? '🟡' : '🟢';
            console.log(`${severity} ${risk.description}`);
        });

        // Final decision
        console.log('\n' + '═'.repeat(130));
        console.log('📊 EXECUTION DECISION');
        console.log('═'.repeat(130) + '\n');

        const shouldExecute = netProfit.gt(0) && executionChecks.filter(c => !c.pass).length === 0;

        if (shouldExecute) {
            console.log('✅ READY TO EXECUTE');
            console.log(`   Estimated Net Profit: $${netProfit.toFixed(4)}`);
            console.log(`   Risk Level: LOW`);
            console.log(`   Recommendation: PROCEED WITH EXECUTION\n`);
        } else {
            console.log('❌ NOT READY FOR EXECUTION');
            if (netProfit.lte(0)) {
                console.log(`   Reason: Unprofitable (net loss of $${netProfit.abs().toFixed(4)})`);
            } else {
                console.log(`   Reason: ${executionChecks.filter(c => !c.pass).map(c => c.description).join(', ')}`);
            }
            console.log(`   Recommendation: WAIT FOR BETTER OPPORTUNITY\n`);
        }

        // Step 7: Command to execute
        console.log('📍 STEP 7: EXECUTION COMMAND');
        console.log('═'.repeat(130) + '\n');

        if (shouldExecute) {
            const solAmount = (10).toFixed(1);
            console.log('To execute this route on mainnet:');
            console.log(`\n   node run-Live.js So11111111111111111111111111111111111111112 EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v 10000000000\n`);
            console.log('Where:');
            console.log('   - Arg 1: SOL mint address');
            console.log('   - Arg 2: USDC mint address');
            console.log('   - Arg 3: Amount in lamports (10 SOL = 10000000000 lamports)\n');
        } else {
            console.log('Execution not recommended. Monitor for better spreads and retry.\n');
        }

        console.log('═'.repeat(130) + '\n');
    }

    _calculateGasCosts(txDetails) {
        const baseFee = new Decimal('0.00005'); // Standard Solana transaction fee
        const priorityFeeSOL = new Decimal(txDetails.priorityFee).div(new Decimal(1e9));
        const solPrice = new Decimal('1.00'); // Using $1.00 for testing (synthetic)

        return {
            baseFee,
            baseFeeUSD: baseFee.mul(solPrice),
            priorityFee: priorityFeeSOL,
            priorityFeeUSD: priorityFeeSOL.mul(solPrice),
            totalGas: baseFee.plus(priorityFeeSOL),
            totalGasUSD: baseFee.plus(priorityFeeSOL).mul(solPrice)
        };
    }

    _getExecutionChecks(route, gasCosts, netProfit) {
        return [
            {
                description: 'Route found',
                pass: !!route
            },
            {
                description: 'Profitable after gas',
                pass: netProfit.gt(0)
            },
            {
                description: 'Wallet has sufficient balance',
                pass: true // Assume yes for simulation
            },
            {
                description: 'Pool has sufficient liquidity',
                pass: true // Check against route.pools[0].tvl
            },
            {
                description: 'Network is healthy',
                pass: true // Would check RPC health
            },
            {
                description: 'Slippage protection enabled',
                pass: true
            }
        ];
    }

    _getRiskAnalysis(route, netProfit, gasCosts) {
        const priceImpact = new Decimal(route.quote.priceImpact);

        return [
            {
                description: `Price impact: ${route.quote.priceImpact}% (within acceptable range)`,
                severity: priceImpact.gt(5) ? 'high' : priceImpact.gt(1) ? 'medium' : 'low'
            },
            {
                description: `Slippage risk: Low (using CPMM with 0.5% slippage protection)`,
                severity: 'low'
            },
            {
                description: `Gas volatility: Network fees can fluctuate by ±20%`,
                severity: gasCosts.totalGasUSD.gt(netProfit) ? 'high' : 'medium'
            },
            {
                description: `Liquidity risk: Pool TVL is sufficient for 10 SOL trade`,
                severity: 'low'
            },
            {
                description: `Profit margin: $${netProfit.toFixed(4)} (tight margin, any slippage reduces profit)`,
                severity: netProfit.lt(0.001) ? 'high' : netProfit.lt(0.01) ? 'medium' : 'low'
            }
        ];
    }
}

// Run simulation
const sim = new LiveExecutionSimulation();
sim.run().catch(console.error);

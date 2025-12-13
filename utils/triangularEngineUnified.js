// triangularEngineUnified.js
//
// Unified triangular arbitrage engine:
//   SOL -> TOKEN -> USDC -> SOL
//
// Requirements:
//   - processor.js exports: processSwap({ pool, dx, opts })
//   - meteoraLivePools.js exports: loadMeteoraLivePools(connection)
//   - raydiumCpmmLivePools.js exports: loadRaydiumCpmmLivePools(connection)
//   - raydiumClmmLivePools.js exports: loadRaydiumClmmLivePools(connection)
//   - orcaClmmLivePools.js exports: loadOrcaClmmLivePools(connection)
//
// All pools must expose (as the loaders do):
//   {
//     poolAddress,
//     poolType: 'dlmm'|'cpmm'|'clmm',
//     dex: 'meteora'|'raydium'|'orca',
//     baseToken: { mint, symbol, decimals },
//     quoteToken: { mint, symbol, decimals },
//     baseDecimals,
//     quoteDecimals,
//     xReserve,       // atomic
//     yReserve,       // atomic
//     fee,            // decimal
//     midPrice,       // optional
//     bins,           // for DLMM, optional
//     clmm,           // for CLMM, optional
//   }
//
// This engine does not use any stale JSON reserves. It trusts loader outputs.

const Decimal = require('decimal.js');

// Your math engine
const processor = require('.//processor.js');

// Your live loaders
const { loadMeteoraLivePools } = require('./meteoraLivePools.js');
const { loadRaydiumCpmmLivePools } = require('./raydiumCPMMlivePools.js');
const { loadRaydiumClmmLivePools } = require('./raydiumCLMMlivePools.js');
const { loadOrcaClmmLivePools } = require('./orcaClmmLivePools.js');

// -----------------------------
// Helpers
// -----------------------------

// Small helpers
const sym = s => (s || '').toString().toUpperCase();
const D = x => new Decimal(x || 0);

// Get atomic reserves and decimals in a consistent shape
function getPoolTokenInfo(pool) {
    const baseSym = sym(pool.baseToken?.symbol || pool.baseSymbol);
    const quoteSym = sym(pool.quoteToken?.symbol || pool.quoteSymbol);

    const baseDecimals = pool.baseDecimals ?? pool.baseToken?.decimals ?? 9;
    const quoteDecimals = pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6;

    const xReserveAtomic = D(pool.xReserve ?? pool.reserve_x_amount ?? pool.raw?.reserve_x_amount ?? 0);
    const yReserveAtomic = D(pool.yReserve ?? pool.reserve_y_amount ?? pool.raw?.reserve_y_amount ?? 0);

    return {
        baseSym,
        quoteSym,
        baseDecimals,
        quoteDecimals,
        xReserveAtomic,
        yReserveAtomic
    };
}

function toDecimal(v) {
    try { return new Decimal(v); } catch { return new Decimal(0); }
}
/*
function sym(s) {
    return (s || '').toString().toUpperCase();
}
*/
function atomicToHuman(atomic, decimals) {
    return toDecimal(atomic).div(Decimal.pow(10, decimals));
}

function humanToAtomic(human, decimals) {
    return toDecimal(human).mul(Decimal.pow(10, decimals));
}

// Build oriented pool object for X -> Y swap
// direction: 'base_to_quote' or 'quote_to_base'
function buildOrientedPool(pool, direction) {
    const baseDec = pool.baseDecimals ?? pool.baseToken?.decimals ?? 9;
    const quoteDec = pool.quoteDecimals ?? pool.quoteToken?.decimals ?? 6;

    if (direction === 'base_to_quote') {
        return {
            ...pool,
            // X = base, Y = quote
            xReserve: pool.xReserve,
            yReserve: pool.yReserve,
            baseDecimals: baseDec,
            quoteDecimals: quoteDec
        };
    } else {
        // X = quote, Y = base
        return {
            ...pool,
            xReserve: pool.yReserve,
            yReserve: pool.xReserve,
            baseDecimals: quoteDec,
            quoteDecimals: baseDec
        };
    }
}

// Simulate one hop with processor using ATOMIC input
// Returns { dxAtomic, dxHuman, dyAtomic, dyHuman, result, orientedPool }
async function simulateHop({ pool, direction, dxAtomic }) {
    const oriented = buildOrientedPool(pool, direction);

    const baseDec = oriented.baseDecimals ?? oriented.baseToken?.decimals ?? 9;
    const quoteDec = oriented.quoteDecimals ?? oriented.quoteToken?.decimals ?? 6;

    const dxAtomicDec = toDecimal(dxAtomic);
    const dxHuman = atomicToHuman(dxAtomicDec, baseDec);

    const res = await processor.processSwap({
        pool: oriented,
        dx: dxAtomicDec.toString(),
        opts: { feeRate: oriented.fee || 0, omitDenorm: false }
    });

    if (!res || res.dy === undefined) {
        throw new Error('processor.processSwap returned no dy');
    }

    const dyHuman = toDecimal(res.dy);
    const dyAtomic = dyHuman.mul(Decimal.pow(10, quoteDec)).floor();

    return {
        dxAtomic: dxAtomicDec,
        dxHuman,
        dyAtomic,
        dyHuman,
        result: res,
        orientedPool: oriented
    };
}

// -----------------------------
// Load all live pools from all DEXes
// -----------------------------
async function loadAllLivePools(connection) {
    const meteora = await loadMeteoraLivePools(connection);
    const raydiumCpmm = await loadRaydiumCpmmLivePools(connection);
    const raydiumClmm = await loadRaydiumClmmLivePools(connection);
    const orcaClmm = await loadOrcaClmmLivePools(connection);

    const all = [
        ...meteora,
        ...raydiumCpmm,
        ...raydiumClmm,
        ...orcaClmm
    ];

    console.log(`🔍 loadAllLivePools: total live pools = ${all.length}`);
    return all;
}

// Orient pool so that pool.base token is ALWAYS the input token for processSwap
function buildOrientedPoolForInput(pool, inputSymbol) {
    const info = getPoolTokenInfo(pool);
    const inSym = sym(inputSymbol);

    // Canonical direction: base -> quote (x -> y)
    if (inSym === info.baseSym) {
        return {
            type: pool.poolType || pool.type || 'cpmm',
            xReserve: info.xReserveAtomic.toString(),
            yReserve: info.yReserveAtomic.toString(),
            baseDecimals: info.baseDecimals,
            quoteDecimals: info.quoteDecimals,
            fee: pool.fee ?? pool.feePct ?? 0,
            baseToken: { symbol: info.baseSym, decimals: info.baseDecimals },
            quoteToken: { symbol: info.quoteSym, decimals: info.quoteDecimals },
            _original: pool
        };
    }

    // Reverse direction: quote -> base, so flip x/y and decimals
    if (inSym === info.quoteSym) {
        return {
            type: pool.poolType || pool.type || 'cpmm',
            xReserve: info.yReserveAtomic.toString(),
            yReserve: info.xReserveAtomic.toString(),
            baseDecimals: info.quoteDecimals,
            quoteDecimals: info.baseDecimals,
            fee: pool.fee ?? pool.feePct ?? 0,
            baseToken: { symbol: info.quoteSym, decimals: info.quoteDecimals },
            quoteToken: { symbol: info.baseSym, decimals: info.baseDecimals },
            _original: pool
        };
    }

    throw new Error(`buildOrientedPoolForInput: pool ${pool.poolAddress || pool.id || 'unknown'} does not contain token ${inSym}`);
}

// Orient pool so that pool.base token is ALWAYS the input token for processSwap
function buildOrientedPoolForInput(pool, inputSymbol) {
    const info = getPoolTokenInfo(pool);
    const inSym = sym(inputSymbol);

    // Canonical direction: base -> quote (x -> y)
    if (inSym === info.baseSym) {
        return {
            type: pool.poolType || pool.type || 'cpmm',
            xReserve: info.xReserveAtomic.toString(),
            yReserve: info.yReserveAtomic.toString(),
            baseDecimals: info.baseDecimals,
            quoteDecimals: info.quoteDecimals,
            fee: pool.fee ?? pool.feePct ?? 0,
            baseToken: { symbol: info.baseSym, decimals: info.baseDecimals },
            quoteToken: { symbol: info.quoteSym, decimals: info.quoteDecimals },
            _original: pool
        };
    }

    // Reverse direction: quote -> base, so flip x/y and decimals
    if (inSym === info.quoteSym) {
        return {
            type: pool.poolType || pool.type || 'cpmm',
            xReserve: info.yReserveAtomic.toString(),
            yReserve: info.xReserveAtomic.toString(),
            baseDecimals: info.quoteDecimals,
            quoteDecimals: info.baseDecimals,
            fee: pool.fee ?? pool.feePct ?? 0,
            baseToken: { symbol: info.quoteSym, decimals: info.quoteDecimals },
            quoteToken: { symbol: info.baseSym, decimals: info.baseDecimals },
            _original: pool
        };
    }

    throw new Error(`buildOrientedPoolForInput: pool ${pool.poolAddress || pool.id || 'unknown'} does not contain token ${inSym}`);
}


/**
 * Simulate a single swap leg:
 *  - pool: raw pool from FINAL_reserves_pool_array.json (dlmm/clmm/cpmm)
 *  - tokenInSymbol: e.g. 'SOL', 'MET', 'USDC'
 *  - amountInAtomic: Decimal | string | number (atomic units of tokenIn)
 *
 * Returns:
 *  {
 *    tokenInSymbol, tokenOutSymbol,
 *    inDecimals, outDecimals,
 *    amountInAtomic, amountOutAtomic,
 *    amountInHuman, amountOutHuman,
 *    feePaidHuman,
 *    midPrice, execPrice, priceImpact
 *  }
 */
async function simulateHopWithMetrics(pool, tokenInSymbol, amountInAtomic) {
    const oriented = buildOrientedPoolForInput(pool, tokenInSymbol); // base token = input
    const inDecimals = oriented.baseDecimals;
    const outDecimals = oriented.quoteDecimals;

    const dxAtomic = D(amountInAtomic);
    const dxHuman = dxAtomic.div(D(10).pow(inDecimals)); // human input

    // Compute canonical mid-price from reserves: y/x in human units
    const xHuman = D(oriented.xReserve).div(D(10).pow(inDecimals));
    const yHuman = D(oriented.yReserve).div(D(10).pow(outDecimals));
    const midPrice = xHuman.gt(0) ? yHuman.div(xHuman) : D(0); // quote per base

    // Run the processor swap: expects atomic input, returns dy in HUMAN units
    const sim = await processor.processSwap({
        pool: oriented,
        dx: dxAtomic.toString(),
        opts: { feeRate: oriented.fee ?? 0, omitDenorm: false }
    });

    if (!sim || typeof sim.dy === 'undefined') {
        throw new Error(`simulateHopWithMetrics: processor returned no dy for pool ${pool.poolAddress || pool.id}`);
    }

    const dyHuman = D(sim.dy);                      // human output
    const feePaidHuman = D(sim.feePaid || 0);       // human input-token fee
    const dxAfterFeeHuman = dxHuman.minus(feePaidHuman).gt(0)
        ? dxHuman.minus(feePaidHuman)
        : dxHuman;

    const execPrice = dxAfterFeeHuman.gt(0)
        ? dyHuman.div(dxAfterFeeHuman)
        : D(0);

    const priceImpact = midPrice.gt(0)
        ? midPrice.minus(execPrice).abs().div(midPrice)
        : D(0);

    const amountOutAtomic = dyHuman.mul(D(10).pow(outDecimals)).floor();

    return {
        poolAddress: pool.poolAddress || pool.id,
        dex: pool.dex,
        poolType: pool.poolType || pool.type,
        tokenInSymbol: sym(tokenInSymbol),
        tokenOutSymbol: sym(oriented.quoteToken.symbol),
        inDecimals,
        outDecimals,
        amountInAtomic: dxAtomic,
        amountOutAtomic,
        amountInHuman: dxHuman,
        amountOutHuman: dyHuman,
        feePaidHuman,
        midPrice,
        execPrice,
        priceImpact
    };
}


// -----------------------------
// Unified SOL → TOKEN → USDC → SOL engine
// -----------------------------
/**
 * findTriangularArbitrageUnified
 *
 * @param {Object} params
 *  - connection: Solana Connection
 *  - inputSol: number (human SOL)
 *  - minProfitPct: minimum % profit to accept (e.g. 0.1 for 0.1%)
 *  - maxRoutes: max number of routes to return (sorted by profit)
 *  - pools (optional): if provided, use these pools instead of loading live
 */
async function findTriangularArbitrageUnified({
    connection,
    inputSol = 10,
    minProfitPct = 0,
    maxRoutes = 20,
    pools: poolsArg = null
} = {}) {
    if (!connection && !poolsArg) {
        throw new Error('Either connection or pools must be provided');
    }

    const pools = poolsArg || await loadAllLivePools(connection);
    if (!Array.isArray(pools) || pools.length === 0) {
        console.log('No pools available for unified triangular engine');
        return [];
    }

    const SOLS = ['SOL', 'WSOL'];
    const USDC = 'USDC';

    const solPools = [];
    const usdcPools = [];
    const solUsdcPools = [];

    for (const p of pools) {
        const b = sym(p.baseToken?.symbol);
        const q = sym(p.quoteToken?.symbol);

        const hasSOL = SOLS.includes(b) || SOLS.includes(q);
        const hasUSDC = (b === USDC || q === USDC);

        if (hasSOL && !hasUSDC) {
            solPools.push(p);
        }
        if (hasUSDC && !hasSOL) {
            usdcPools.push(p);
        }
        if (hasSOL && hasUSDC) {
            solUsdcPools.push(p);
        }
    }

    console.log(`🔍 Unified engine: SOL pools=${solPools.length}, USDC pools=${usdcPools.length}, SOL/USDC pools=${solUsdcPools.length}`);

    const inputLamports = humanToAtomic(inputSol, 9).floor();
    const results = [];

    // Outer: SOL ↔ TOKEN pool
    for (const solPool of solPools) {
        const baseSym = sym(solPool.baseToken?.symbol);
        const quoteSym = sym(solPool.quoteToken?.symbol);

        let intermediateSym;
        let dir1;

        if (SOLS.includes(baseSym)) {
            intermediateSym = quoteSym;
            dir1 = 'base_to_quote'; // SOL (base) -> TOKEN (quote)
        } else {
            intermediateSym = baseSym;
            dir1 = 'quote_to_base'; // SOL (quote) -> TOKEN (base)
        }

        if (!intermediateSym || intermediateSym === '' || intermediateSym === USDC) {
            continue;
        }

        // Find TOKEN ↔ USDC pool
        const candidatesUSDC = usdcPools.filter(p => {
            const b = sym(p.baseToken?.symbol);
            const q = sym(p.quoteToken?.symbol);
            return (b === intermediateSym && q === USDC) || (q === intermediateSym && b === USDC);
        });

        if (candidatesUSDC.length === 0) continue;

        for (const usdcPool of candidatesUSDC) {
            const b2 = sym(usdcPool.baseToken?.symbol);
            const q2 = sym(usdcPool.quoteToken?.symbol);

            let dir2;
            if (b2 === intermediateSym && q2 === USDC) {
                dir2 = 'base_to_quote'; // TOKEN(base) -> USDC(quote)
            } else {
                dir2 = 'quote_to_base'; // TOKEN(quote) -> USDC(base)
            }

            // For full loop, we also need a SOL/USDC pool
            for (const solUsdcPool of solUsdcPools) {
                const b3 = sym(solUsdcPool.baseToken?.symbol);
                const q3 = sym(solUsdcPool.quoteToken?.symbol);

                let dir3;
                if (SOLS.includes(b3) && q3 === USDC) {
                    // SOL base, USDC quote; we are going USDC -> SOL
                    dir3 = 'quote_to_base';
                } else if (b3 === USDC && SOLS.includes(q3)) {
                    // USDC base, SOL quote; we are going USDC -> SOL
                    dir3 = 'base_to_quote';
                } else {
                    continue;
                }

                // Simulate 3 legs
                try {
                    // LEG 1: SOL -> TOKEN
                    const hop1 = await simulateHop({
                        pool: solPool,
                        direction: dir1,
                        dxAtomic: inputLamports
                    });

                    if (hop1.dyAtomic.lte(0)) continue;

                    // LEG 2: TOKEN -> USDC
                    const hop2 = await simulateHop({
                        pool: usdcPool,
                        direction: dir2,
                        dxAtomic: hop1.dyAtomic
                    });

                    if (hop2.dyAtomic.lte(0)) continue;

                    // LEG 3: USDC -> SOL
                    const hop3 = await simulateHop({
                        pool: solUsdcPool,
                        direction: dir3,
                        dxAtomic: hop2.dyAtomic
                    });

                    if (hop3.dyAtomic.lte(0)) continue;

                    const finalSolAtomic = hop3.dyAtomic;
                    const finalSolHuman = atomicToHuman(finalSolAtomic, 9);

                    const profitSol = finalSolHuman.minus(inputSol);
                    const profitPct = profitSol.div(inputSol).mul(100);

                    // Enforce threshold
                    if (profitPct.lt(minProfitPct)) {
                        // still record, but mark not profitable if < 0 anyway
                    }

                    const routeDetails = {
                        route: {
                            leg1: {
                                pool: {
                                    poolAddress: solPool.poolAddress,
                                    poolType: solPool.poolType,
                                    dex: solPool.dex,
                                    baseToken: solPool.baseToken,
                                    quoteToken: solPool.quoteToken
                                },
                                direction: dir1,
                                inputAtomic: hop1.dxAtomic.toString(),
                                inputHuman: hop1.dxHuman.toString(),
                                outputAtomic: hop1.dyAtomic.toString(),
                                outputHuman: hop1.dyHuman.toString(),
                                midPrice: hop1.result.midPrice?.toString?.() || String(hop1.result.midPrice || ''),
                                executionPrice: hop1.result.executionPrice?.toString?.() || String(hop1.result.executionPrice || ''),
                                priceImpact: hop1.result.priceImpact?.toString?.() || String(hop1.result.priceImpact || ''),
                                feePaid: hop1.result.feePaid?.toString?.() || String(hop1.result.feePaid || '')
                            },
                            leg2: {
                                pool: {
                                    poolAddress: usdcPool.poolAddress,
                                    poolType: usdcPool.poolType,
                                    dex: usdcPool.dex,
                                    baseToken: usdcPool.baseToken,
                                    quoteToken: usdcPool.quoteToken
                                },
                                direction: dir2,
                                inputAtomic: hop2.dxAtomic.toString(),
                                inputHuman: hop2.dxHuman.toString(),
                                outputAtomic: hop2.dyAtomic.toString(),
                                outputHuman: hop2.dyHuman.toString(),
                                midPrice: hop2.result.midPrice?.toString?.() || String(hop2.result.midPrice || ''),
                                executionPrice: hop2.result.executionPrice?.toString?.() || String(hop2.result.executionPrice || ''),
                                priceImpact: hop2.result.priceImpact?.toString?.() || String(hop2.result.priceImpact || ''),
                                feePaid: hop2.result.feePaid?.toString?.() || String(hop2.result.feePaid || '')
                            },
                            leg3: {
                                pool: {
                                    poolAddress: solUsdcPool.poolAddress,
                                    poolType: solUsdcPool.poolType,
                                    dex: solUsdcPool.dex,
                                    baseToken: solUsdcPool.baseToken,
                                    quoteToken: solUsdcPool.quoteToken
                                },
                                direction: dir3,
                                inputAtomic: hop3.dxAtomic.toString(),
                                inputHuman: hop3.dxHuman.toString(),
                                outputAtomic: hop3.dyAtomic.toString(),
                                outputHuman: hop3.dyHuman.toString(),
                                midPrice: hop3.result.midPrice?.toString?.() || String(hop3.result.midPrice || ''),
                                executionPrice: hop3.result.executionPrice?.toString?.() || String(hop3.result.executionPrice || ''),
                                priceImpact: hop3.result.priceImpact?.toString?.() || String(hop3.result.priceImpact || ''),
                                feePaid: hop3.result.feePaid?.toString?.() || String(hop3.result.feePaid || '')
                            }
                        },
                        input: {
                            sol: inputSol,
                            lamports: inputLamports.toString()
                        },
                        output: {
                            sol: finalSolHuman.toNumber(),
                            lamports: finalSolAtomic.toString()
                        },
                        profit: {
                            sol: profitSol.toNumber(),
                            lamports: finalSolAtomic.minus(inputLamports).toString(),
                            percent: profitPct.toNumber()
                        },
                        isProfitable: profitSol.gt(0),
                        tokens: {
                            intermediate: intermediateSym,
                            quote: USDC
                        },
                        pools: {
                            solPool: solPool.poolAddress,
                            tokenUsdcPool: usdcPool.poolAddress,
                            solUsdcPool: solUsdcPool.poolAddress
                        }
                    };

                    results.push(routeDetails);
                } catch (e) {
                    // Skip broken route
                    // console.log('Route simulation error:', e.message);
                    continue;
                }
            }
        }
    }

    // Sort by profit descending
    results.sort((a, b) => {
        const A = toDecimal(a.profit.sol || 0);
        const B = toDecimal(b.profit.sol || 0);
        return B.comparedTo(A);
    });

    return results.slice(0, maxRoutes);
}

// -----------------------------
// Exports
// -----------------------------
module.exports = {
    findTriangularArbitrageUnified,
    loadAllLivePools,   // useful for your runner
    buildOrientedPool,  // exported in case you want to reuse
    atomicToHuman,
    humanToAtomic,
    simulateHopWithMetrics,
    toDecimal
};

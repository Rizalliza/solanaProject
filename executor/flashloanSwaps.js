// flashloanSwap.js
// CommonJS module
// Purpose:
//  1) provide concrete per-DEX swap instruction builders (Raydium CLMM/CPMM, Orca Whirlpools, Meteora DLMM)
//  2) provide a generic flashloan transaction wrapper: buildFlashloanTx(...) that accepts a provider-specific
//     flashloanInstructionBuilder (e.g. Kamino) which must construct the actual flashloan instruction and
//     wire the callback accounts that will receive the swap CPI instructions.
//
// IMPORTANT:
//  - This file does NOT invent a Kamino ABI. You MUST provide a Kamino-specific `flashloanInstructionBuilder`
//    function when calling `buildFlashloanTx`. Example usage is shown at the bottom.
//  - The DEX builders attempt to use the SDK functions present in your environment. They are defensive and
//    will produce informative errors if the SDK does not expose the expected helper functions.
//
// Usage:
//  const { buildSwapIxForPool, buildFlashloanTx } = require('./flashloanSwap');
//  // prepare route of oriented pools, create flashloanInstructionBuilder for Kamino, then:
//  const tx = await buildFlashloanTx({ connection, payer, loanMint, loanAmount, route, flashloanInstructionBuilder });
//  await connection.sendTransaction(tx, [payer], ...)

const {
    Transaction,
    PublicKey,
    SYSVAR_RENT_PUBKEY,
    SystemProgram,
} = require('@solana/web3.js');

const { toDecimal, Decimal } = require('../utils/decimals');

// Defensive SDK loads (use installed SDKs if available)
let RaydiumSdkV2 = null;
let RaydiumSdk = null;
let OrcaWhirlpoolSdk = null;
let MeteoraSdk = null;
try { RaydiumSdkV2 = require('@raydium-io/raydium-sdk-v2'); } catch (e) { }
try { RaydiumSdk = require('@raydium-io/raydium-sdk'); } catch (e) { }
try { OrcaWhirlpoolSdk = require('@orca-so/whirlpools-sdk'); } catch (e) { }
try { MeteoraSdk = require('@meteora-ag/dlmm'); } catch (e) { }

// ---------- Helpers ----------
function ensure(condition, message) {
    if (!condition) throw new Error(message || 'assert failed');
}
function pubkeyOf(v) {
    if (!v) return null;
    if (v instanceof PublicKey) return v;
    return new PublicKey(v);
}
function asDecimal(v) {
    if (v instanceof Decimal) return v;
    if (v === undefined || v === null) return new Decimal(0);
    return new Decimal(v.toString());
}

// ---------- Swap instruction builders (SDK-first) ----------

// buildSwapIxForPool(pool, amountIn, payerPubkey, opts)
// pool: normalized pool object produced by your loader (must include dex, type, poolAddress, inputMint, outputMint)
// amountIn: string|number|Decimal (atomic units)
// payerPubkey: PublicKey of payer (the account that will sign / fund any temporary token accounts)
// opts: { slippageBps?: number, sdkRawState?: pool.clmm / pool.rawWhirlpool / pool.dlmm }
async function buildSwapIxForPool(pool, amountIn, payerPubkey, opts = {}) {
    if (!pool || !pool.dex) throw new Error('pool must include dex field');
    const amt = asDecimal(amountIn);
    ensure(amt.gt(0), 'amountIn must be > 0');

    const payer = pubkeyOf(payerPubkey);

    // Raydium (prefer v2)
    if (pool.dex === 'raydium') {
        // If CPMM
        if (pool.type === 'cpmm') {
            // Raydium SDK v2 may expose an Amm or similar with makeSwapInstruction
            const Amm = (RaydiumSdkV2 && (RaydiumSdkV2.Amm || RaydiumSdkV2.AMM)) || (RaydiumSdk && RaydiumSdk.Amm);
            if (Amm && typeof Amm.makeSwapInstruction === 'function') {
                // SDK-specific signature varies; attempt common one
                try {
                    // Many SDKs accept an options object. We pass poolAddress, amountIn, payer
                    return await Amm.makeSwapInstruction({
                        poolAddress: pool.poolAddress,
                        inputMint: pool.inputMint,
                        amount: amt.toFixed(0),
                        payer
                    });
                } catch (e) {
                    // try alternate signature
                    try {
                        return Amm.makeSwapInstruction(pool.poolAddress, pool.inputMint, amt.toFixed(0), payer);
                    } catch (e2) {
                        throw new Error('Raydium CPMM: makeSwapInstruction failed: ' + (e2.message || e2));
                    }
                }
            }
            throw new Error('Raydium CPMM: Amm.makeSwapInstruction not found in installed SDK');
        }

        // CLMM (concentrated liquidity)
        if (pool.type === 'clmm') {
            // Raydium v2 exposes Clmm.* helpers (ClmmInstrument, Clmm.swap)
            const Clmm = RaydiumSdkV2 && RaydiumSdkV2.Clmm;
            if (Clmm) {
                // prefer a high-level instruction builder if present
                if (typeof Clmm.makeSwapInstruction === 'function') {
                    try {
                        return await Clmm.makeSwapInstruction({
                            poolAddress: pool.poolAddress,
                            amountIn: amt.toFixed(0),
                            byInput: true,
                            payer
                        });
                    } catch (e) {
                        // fallthrough
                    }
                }
                // try swapQuote + build instruction flow if SDK exposes it
                if (typeof Clmm.swapQuoteByInputToken === 'function' && typeof Clmm.makeSwapInstructionFromQuote === 'function') {
                    const quote = await Clmm.swapQuoteByInputToken(pool.poolAddress, amt.toFixed(0)).catch(() => null);
                    if (!quote) throw new Error('Raydium CLMM: unable to get quote via Clmm.swapQuoteByInputToken');
                    return await Clmm.makeSwapInstructionFromQuote(pool.poolAddress, quote, payer);
                }
                // If none of the above, attempt to use low-level ClmmInstrument swap (some SDKs)
                if (typeof Clmm.swap === 'function') {
                    // NOTE: this may return a set of instructions instead of a single one
                    const maybe = await Clmm.swap(pool.poolAddress, { amountIn: amt.toFixed(0), byInput: true, payer }).catch(() => null);
                    if (maybe && maybe.instructions) {
                        // return TransactionInstruction[] array
                        return maybe.instructions;
                    }
                    if (maybe && maybe.instruction) return maybe.instruction;
                }
            }
            throw new Error('Raydium CLMM: no supported instruction builder found in Raydium SDK v2');
        }
    }

    // Orca whirlpools
    if (pool.dex === 'orca') {
        if (!OrcaWhirlpoolSdk) throw new Error('Orca Whirlpool SDK not installed');
        const { WhirlpoolContext, buildWhirlpoolClient } = OrcaWhirlpoolSdk;
        if (!WhirlpoolContext || !buildWhirlpoolClient) throw new Error('Orca Whirlpool SDK missing buildWhirlpoolClient/WhirlpoolContext');
        const client = buildWhirlpoolClient(WhirlpoolContext); // some SDK variants want context.withConnection
        // If client provides makeSwapIx or swap builder
        if (client && typeof client.getPool === 'function' && typeof client.swap === 'function') {
            const poolObj = pool.rawWhirlpool || (await client.getPool(pubkeyOf(pool.poolAddress)));
            // build quote first if available
            let quote = null;
            if (typeof client.swapQuoteByInputToken === 'function') {
                quote = await client.swapQuoteByInputToken(poolObj, pool.inputMint || pool.tokenMintA, amt.toFixed(0), opts.slippageBps || 100).catch(() => null);
            }
            // client.swap(pool, quote) may return instructions
            if (quote && typeof client.swap === 'function') {
                const swapIx = await client.swap(poolObj, quote).catch(() => null);
                if (swapIx) return swapIx;
            }
            // fallback: client.swapIx builder (some SDKs)
            if (typeof client.makeSwapInstruction === 'function') {
                return await client.makeSwapInstruction(poolObj, pool.inputMint || pool.tokenMintA, amt.toFixed(0), { slippageBps: opts.slippageBps || 100, payer });
            }
        }
        throw new Error('Orca Whirlpool: unable to construct swap instruction with installed SDK');
    }

    // Meteora DLMM
    if (pool.dex === 'meteora') {
        if (!MeteoraSdk) throw new Error('Meteora DLMM SDK not installed');
        // Meteora SDK usually exposes DlmmClient with a makeSwapInstruction or simulateSwap
        if (MeteoraSdk.DlmmClient) {
            const client = new MeteoraSdk.DlmmClient(opts.connection || null);
            if (typeof client.makeSwapInstruction === 'function') {
                return await client.makeSwapInstruction({
                    poolAddress: pubkeyOf(pool.poolAddress),
                    inputMint: pool.inputMint,
                    amountIn: amt.toFixed(0),
                    user: payer
                });
            }
        }
        // fallback: if you have pool.dlmm.rawPool and a makeSwap helper
        if (pool.dlmm && pool.dlmm.rawPool && typeof MeteoraSdk.makeSwapInstruction === 'function') {
            return await MeteoraSdk.makeSwapInstruction(pool.dlmm.rawPool, pool.inputMint, amt.toFixed(0), payer);
        }
        throw new Error('Meteora DLMM: unable to build swap instruction with installed SDK');
    }

    // Unknown dex
    throw new Error('Unsupported pool.dex: ' + pool.dex);
}

// ---------- Generic flashloan wrapper ----------
// buildFlashloanTx(options)
// options:
//   - connection
//   - payerKeypair (Keypair)
//   - loanMint (string|PublicKey) - mint to borrow
//   - loanAmount (string|number|Decimal) - atomic units
//   - route (array of oriented pools) - each pool must include inputMint/outputMint matching route order
//   - flashloanInstructionBuilder: async function({ loanMint, loanAmount, borrowerProgramId, callbackAccounts, callbackData }) => TransactionInstruction
//       This is provider-specific (Kamino). It must return a TransactionInstruction that triggers the flashloan and arranges for the callback CPI.
//       * borrowerProgramId *should* be the program id that will receive the callback and which will execute the swap CPI instructions.
//       * callbackAccounts must include accounts that the flashloan program will pass to your callback (borrower) program. Typically the callback accounts include the program id and user authority.
//   - borrowerProgramId: PublicKey - the program that will be invoked by the flashloan provider to run the swap CPI. Typically this is the program account of your on-chain program, but for pure client-side flashloans many providers allow a 'borrower' program that is the same program id as the flashloan provider or a defined callback; consult provider docs.
//   - opts: { slippageBps, computeBudget ... }
// Returns: { tx: Transaction, requiredSigners: Keypair[] }
//
// NOTES:
//  - Because the **callback program** (the on-chain program invoked by the flashloan) must include CPI instructions (to Raydium/Orca/Meteora), purely client-side bots need a pre-deployed "borrower program" to receive the callback and perform CPI instructions. Many flashloan providers allow "invoke your program id" as callback, but program must be deployed and accept the callback data.
//  - If the provider supports "client-side callback" (some specialized providers do), then builder can put swap instructions as part of the flashloan instruction accounts; this is provider-specific.
async function buildFlashloanTx({
    connection,
    payerKeypair,
    loanMint,
    loanAmount,
    route,
    flashloanInstructionBuilder,
    borrowerProgramId,
    opts = {}
}) {
    ensure(connection, 'connection required');
    ensure(payerKeypair, 'payerKeypair required');
    ensure(flashloanInstructionBuilder && typeof flashloanInstructionBuilder === 'function', 'flashloanInstructionBuilder function required');
    ensure(route && Array.isArray(route) && route.length > 0, 'route required');

    // Build per-hop swap instructions (these will be executed inside the callback)
    // IMPORTANT: we don't create the callback transaction here — we produce the collection of instructions
    // that the borrower program must execute atomically inside the flashloan callback.
    const perHopIxs = [];
    for (const hop of route) {
        // each buildSwapIxForPool may return a TransactionInstruction or array of them
        const ixOrArray = await buildSwapIxForPool(hop, loanAmount, payerKeypair.publicKey, { connection, slippageBps: opts.slippageBps || 100 });
        if (!ixOrArray) throw new Error('buildSwapIxForPool returned nothing for pool: ' + (hop.poolAddress || 'unknown'));
        if (Array.isArray(ixOrArray)) {
            perHopIxs.push(...ixOrArray);
        } else {
            perHopIxs.push(ixOrArray);
        }
    }

    // The flashloanInstructionBuilder must accept the set of callback instructions encoded
    // in whatever format the provider requires (it may require serialized instruction data, or the callback account to be a program on-chain).
    // We'll pass a standard shape: { loanMint, loanAmount, callbackIxs, borrowerProgramId, callbackAccounts, callbackData }
    const callbackPayload = {
        loanMint: loanMint ? pubkeyOf(loanMint).toBase58() : null,
        loanAmount: asDecimal(loanAmount).toFixed(0),
        // NOTE: many providers do NOT accept raw TransactionInstruction objects as callback payload.
        // Usually you must deploy a borrower program that executes CPI to DEXs. So here we pass the instruction list
        // so the user can adapt flashloanInstructionBuilder to the provider's required format.
        callbackIxs: perHopIxs,
        borrowerProgramId: borrowerProgramId ? pubkeyOf(borrowerProgramId).toBase58() : null
    };

    // Ask the builder to produce the flashloan instruction; this is provider-specific (Kamino)
    const flashloanIx = await flashloanInstructionBuilder({
        connection,
        loanMint,
        loanAmount,
        borrowerProgramId,
        callbackIxs: perHopIxs,
        callbackPayload,
        payer: payerKeypair.publicKey,
        opts
    });

    ensure(flashloanIx, 'flashloanInstructionBuilder did not return an instruction');

    const tx = new Transaction();
    // Optionally: add compute budget / priority fee instructions from opts
    if (opts.computeBudgetInstruction) tx.add(opts.computeBudgetInstruction);
    tx.add(flashloanIx);

    // return tx and signers
    return { tx, requiredSigners: [payerKeypair] };
}

// ---------- Example Kamino flashloanInstructionBuilder (PSEUDO) ----------
// This is a placeholder example showing the required shape. It will NOT run as-is because the Kamino
// program/layout may differ. Replace with the correct Kamino ABI.
//
// Example shape (pseudo):
// async function kaminoFlashloanBuilder({ connection, loanMint, loanAmount, borrowerProgramId, callbackIxs, payer }) {
//   // 1) serialize callbackIxs or prepare accounts for the on-chain borrower program
//   // 2) construct instruction data according to Kamino's flashloan ABI
//   // 3) return new TransactionInstruction({ programId: KAMINO_PROGRAM_ID, keys: [...], data: Buffer.from(serialized) })
// // }
//
// Provide an actual Kamino builder here (I can write it if you give me the Kamino program id and the exact callback ABIs).
//
// ---------- Exported API ----------
module.exports = {
    buildSwapIxForPool,
    buildFlashloanTx,
    // helper exports for user convenience
    _sdk: {
        raydiumV2: !!RaydiumSdkV2,
        raydiumV1: !!RaydiumSdk,
        orca: !!OrcaWhirlpoolSdk,
        meteora: !!MeteoraSdk
    }
};

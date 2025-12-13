// raydiumCpmmLivePools.js
//
// Live Raydium CPMM (XYK) loader
// Matches the normalized pool shape your processor & arbitrage engine require.
// Uses FINAL_reserves_pool_array.json metadata + live RPC account parsing.

const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');
const { Connection, PublicKey } = require('@solana/web3.js');

// JSON file (metadata)
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_POOLS_JSON = path.join(PROJECT_ROOT, 'output', 'FINAL_reserves_pool_array.json');

// -----------------------------
// Helpers
// -----------------------------
function toDecimal(v) {
    try { return new Decimal(v); } catch { return new Decimal(0); }
}

function normalizeDecimals(baseToken, quoteToken, bd, qd) {
    const b = (baseToken?.symbol || '').toUpperCase();
    const q = (quoteToken?.symbol || '').toUpperCase();

    if (b === 'SOL' || b === 'WSOL') bd = 9;
    if (q === 'SOL' || q === 'WSOL') qd = 9;
    if (b === 'USDC') bd = 6;
    if (q === 'USDC') qd = 6;

    if (bd == null) bd = 9;
    if (qd == null) qd = 6;

    return { baseDecimals: bd, quoteDecimals: qd };
}

function isValid58(a) {
    if (!a || typeof a !== 'string') return false;
    const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    if (a.length < 32 || a.length > 44) return false;
    for (const c of a) if (!A.includes(c)) return false;
    return true;
}

// -----------------------------
// 1) Load only Raydium CPMM metadata
// -----------------------------
function loadCpmmMetadata(pathJSON = DEFAULT_POOLS_JSON) {
    if (!fs.existsSync(pathJSON)) return [];

    const raw = JSON.parse(fs.readFileSync(pathJSON, 'utf8'));
    if (!Array.isArray(raw)) return [];

    const out = raw.filter(p => {
        const dex = (p.dex || '').toLowerCase();
        const type = (p.poolType || p.type || '').toLowerCase();
        if (!(dex === 'raydium' && type.includes('cpmm'))) return false;
        const addr = p.id || p.address || p.poolAddress || p.raw?.address;
        if (!isValid58(addr)) {
            console.log(`[raydiumCpmm] Skipping invalid address ${addr || 'unknown'}`);
            return false;
        }
        return true;
    });

    console.log(`[raydiumCpmm] Found ${out.length} CPMM metadata pools`);
    return out;
}

// -----------------------------
// 2) Parse live Raydium CPMM reserves from RPC account
// -----------------------------
async function fetchCpmmReserves(connection, poolAddress) {
    const info = await connection.getAccountInfo(new PublicKey(poolAddress));
    if (!info || !info.data) throw new Error('No CPMM account data');

    const buf = info.data;

    // Raydium v4 CPMM layout:
    // reserveA @ offset 8 (u64)
    // reserveB @ offset 16 (u64)
    // These offsets are stable in AMM v4.
    const reserveA = buf.readBigUInt64LE(8);
    const reserveB = buf.readBigUInt64LE(16);

    return {
        xReserve: reserveA.toString(),
        yReserve: reserveB.toString()
    };
}

// -----------------------------
// Normalize base model (metadata only)
// -----------------------------
function normalizeCpmmMetadata(meta) {
    const addr =
        meta.id ||
        meta.address ||
        meta.poolAddress ||
        meta.raw?.address;

    if (!isValid58(addr)) throw new Error(`Invalid CPMM address: ${addr}`);

    const baseToken = {
        mint: meta.baseToken?.mint || meta.baseMint || meta.raw?.mint_x || null,
        symbol: meta.baseToken?.symbol || meta.baseSymbol || 'UNKNOWN',
        decimals: meta.baseToken?.decimals ?? meta.baseDecimals ?? 9
    };

    const quoteToken = {
        mint: meta.quoteToken?.mint || meta.quoteMint || meta.raw?.mint_y || null,
        symbol: meta.quoteToken?.symbol || meta.quoteSymbol || 'UNKNOWN',
        decimals: meta.quoteToken?.decimals ?? meta.quoteDecimals ?? 6
    };

    const { baseDecimals, quoteDecimals } = normalizeDecimals(
        baseToken, quoteToken, baseToken.decimals, quoteToken.decimals
    );

    let fee = 0;
    if (meta.fee != null) fee = Number(meta.fee);
    else if (meta.raw?.feeNumerator != null && meta.raw?.feeDenominator != null)
        fee = Number(meta.raw.feeNumerator) / Number(meta.raw.feeDenominator);

    return {
        poolAddress: addr,
        poolType: 'cpmm',
        dex: 'raydium',

        baseToken,
        quoteToken,
        baseDecimals,
        quoteDecimals,

        xReserve: '0',
        yReserve: '0',

        fee,
        bins: null,
        clmm: null,
        midPrice: 0,

        _original: meta
    };
}

// -----------------------------
// Enrich CPMM pool with live reserves
// -----------------------------
async function enrichCpmm(connection, meta) {
    const base = normalizeCpmmMetadata(meta);

    try {
        const fresh = await fetchCpmmReserves(connection, base.poolAddress);

        const x = toDecimal(fresh.xReserve);
        const y = toDecimal(fresh.yReserve);

        const xH = x.div(Decimal.pow(10, base.baseDecimals));
        const yH = y.div(Decimal.pow(10, base.quoteDecimals));

        const mid = xH.gt(0) ? yH.div(xH).toString() : '0';

        return {
            ...base,
            xReserve: fresh.xReserve,
            yReserve: fresh.yReserve,
            midPrice: mid,
            _reserveSource: 'live'
        };
    } catch (e) {
        console.warn(`[raydiumCpmm] Live fetch failed ${base.poolAddress}:`, e.message);
        return base;
    }
}

// -----------------------------
// Load all Raydium CPMM with live reserves
// -----------------------------
async function loadRaydiumCpmmLivePools(connection, jsonPath = DEFAULT_POOLS_JSON) {
    const meta = loadCpmmMetadata(jsonPath);
    const out = [];

    for (const m of meta) out.push(await enrichCpmm(connection, m));
    return out;
}

module.exports = {
    loadRaydiumCpmmLivePools
};

// raydiumClmmLivePools.js
//
// Live Raydium CLMM loader
// Uses FINAL_reserves_pool_array.json metadata + live RPC tick arrays from chain
// Computes virtual XY reserves suitable for XY swap simulator.

const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');
const { Connection, PublicKey } = require('@solana/web3.js');

// metadata json
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_POOLS_JSON = path.join(PROJECT_ROOT, 'output', 'FINAL_reserves_pool_array.json');

function toDecimal(v) { try { return new Decimal(v); } catch { return new Decimal(0); } }

function isValid58(a) {
    if (!a || typeof a !== 'string') return false;
    const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    if (a.length < 32 || a.length > 44) return false;
    for (const c of a) if (!A.includes(c)) return false;
    return true;
}

function normalizeDecimals(base, quote, bd, qd) {
    const b = (base?.symbol || '').toUpperCase();
    const q = (quote?.symbol || '').toUpperCase();
    if (b === 'SOL' || b === 'WSOL') bd = 9;
    if (q === 'SOL' || q === 'WSOL') qd = 9;
    if (b === 'USDC') bd = 6;
    if (q === 'USDC') qd = 6;
    if (bd == null) bd = 9;
    if (qd == null) qd = 6;
    return { baseDecimals: bd, quoteDecimals: qd };
}

// --------------------------------------------
// 1) Metadata only
// --------------------------------------------
function loadClmmMetadata(pathJSON = DEFAULT_POOLS_JSON) {
    if (!fs.existsSync(pathJSON)) return [];
    const raw = JSON.parse(fs.readFileSync(pathJSON, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const out = raw.filter(p => {
        const dex = (p.dex || '').toLowerCase();
        const t = (p.poolType || p.type || '').toLowerCase();
        return dex === 'raydium' && t.includes('clmm');
    });
    console.log(`[raydiumClmm] Found ${out.length} CLMM metadata pools`);
    return out;
}

// --------------------------------------------
// 2) Fetch tick arrays & compute virtual reserves
// --------------------------------------------
async function fetchClmmState(connection, poolAddress) {
    // Raydium CLMM layout (v2):
    // We need:
    //  - tickCurrent
    //  - liquidity
    //  - sqrtPrice
    //  - tick array accounts

    const info = await connection.getAccountInfo(new PublicKey(poolAddress));
    if (!info || !info.data) throw new Error('No CLMM account');

    const buf = info.data;

    // Offsets from Raydium CLMM v2 layout
    const sqrtPriceX64 = Number(buf.readBigUInt64LE(16));
    const liquidity = Number(buf.readBigUInt64LE(24));
    const tickCurrent = buf.readInt32LE(32);

    return {
        sqrtPriceX64,
        liquidity,
        tickCurrent
    };
}

// Compute virtual XY reserves from sqrtPrice, liquidity
function sqrtPriceToXY(sqrtPriceX64, liquidity) {
    const sqrtP = new Decimal(sqrtPriceX64).div(2 ** 64);
    const L = new Decimal(liquidity);

    const price = sqrtP.pow(2);

    const x = L.div(sqrtP);
    const y = L.mul(sqrtP);

    return { x, y, price };
}

// --------------------------------------------
// Normalize metadata to base model
// --------------------------------------------
function normalizeClmmMetadata(meta) {
    const addr = meta.id || meta.poolAddress || meta.address;
    if (!isValid58(addr)) throw new Error(`Invalid CLMM address: ${addr}`);

    const baseToken = {
        mint: meta.baseToken?.mint || meta.baseMint || null,
        symbol: meta.baseToken?.symbol || 'UNKNOWN',
        decimals: meta.baseToken?.decimals ?? meta.baseDecimals ?? 9
    };

    const quoteToken = {
        mint: meta.quoteToken?.mint || meta.quoteMint || null,
        symbol: meta.quoteToken?.symbol || 'UNKNOWN',
        decimals: meta.quoteToken?.decimals ?? meta.quoteDecimals ?? 6
    };

    const { baseDecimals, quoteDecimals } =
        normalizeDecimals(baseToken, quoteToken, baseToken.decimals, quoteToken.decimals);

    let fee = 0;
    if (meta.fee != null) fee = Number(meta.fee);

    return {
        poolAddress: addr,
        poolType: 'clmm',
        dex: 'raydium',

        baseToken, quoteToken,
        baseDecimals, quoteDecimals,

        xReserve: '0',
        yReserve: '0',
        fee,

        bins: null,
        clmm: true,

        midPrice: 0,
        _original: meta
    };
}

// --------------------------------------------
// Enrich CLMM with virtual reserves
// --------------------------------------------
async function enrichClmm(connection, meta) {
    const base = normalizeClmmMetadata(meta);

    try {
        const state = await fetchClmmState(connection, base.poolAddress);

        const { x, y, price } =
            sqrtPriceToXY(state.sqrtPriceX64, state.liquidity);

        const xAtomic = x.mul(Decimal.pow(10, base.baseDecimals));
        const yAtomic = y.mul(Decimal.pow(10, base.quoteDecimals));

        return {
            ...base,
            xReserve: xAtomic.floor().toString(),
            yReserve: yAtomic.floor().toString(),
            midPrice: price.toString(),
            _reserveSource: 'live'
        };
    } catch (e) {
        console.warn(`[raydiumClmm] Live fetch failed ${base.poolAddress}:`, e.message);
        return base;
    }
}

// --------------------------------------------
// Batch load
// --------------------------------------------
async function loadRaydiumClmmLivePools(connection, pathJSON = DEFAULT_POOLS_JSON) {
    const meta = loadClmmMetadata(pathJSON);
    const out = [];
    for (const m of meta) out.push(await enrichClmm(connection, m));
    return out;
}

module.exports = { loadRaydiumClmmLivePools };

// orcaClmmLivePools.js
//
// Live Orca CLMM (Whirlpool) loader.
// Uses JSON metadata + RPC fetch of the Whirlpool account.
// Computes virtual XY reserves via sqrtPrice & liquidity.

const fs = require('fs');
const path = require('path');
const Decimal = require('decimal.js');
const { Connection, PublicKey } = require('@solana/web3.js');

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
    const b = (base.symbol || '').toUpperCase();
    const q = (quote.symbol || '').toUpperCase();
    if (b === 'SOL' || b === 'WSOL') bd = 9;
    if (q === 'SOL' || q === 'WSOL') qd = 9;
    if (b === 'USDC') bd = 6;
    if (q === 'USDC') qd = 6;
    if (bd == null) bd = 9;
    if (qd == null) qd = 6;
    return { baseDecimals: bd, quoteDecimals: qd };
}

// --------------------------------------------
// 1) Metadata
// --------------------------------------------
function loadOrcaClmmMetadata(pathJSON = DEFAULT_POOLS_JSON) {
    if (!fs.existsSync(pathJSON)) return [];
    const raw = JSON.parse(fs.readFileSync(pathJSON, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const out = raw.filter(p => {
        const dex = (p.dex || '').toLowerCase();
        const t = (p.poolType || p.type || '').toLowerCase();
        return dex === 'orca' && t.includes('clmm');
    });
    console.log(`[orcaClmm] Found ${out.length} Orca CLMM metadata pools`);
    return out;
}

// --------------------------------------------
// 2) Fetch Whirlpool state
// --------------------------------------------
async function fetchOrcaClmmState(connection, poolAddress) {
    const info = await connection.getAccountInfo(new PublicKey(poolAddress));
    if (!info || !info.data) throw new Error('No Whirlpool account');

    const buf = info.data;

    // Whirlpool layout:
    // sqrtPrice @ offset 16 (u128)
    // liquidity @ offset 32 (u128)
    const sqrtPrice = new Decimal(
        (buf.readBigUInt64LE(16) + (BigInt(buf.readBigUInt64LE(24)) << 64)).toString()
    );

    const liquidity = new Decimal(
        (buf.readBigUInt64LE(32) + (BigInt(buf.readBigUInt64LE(40)) << 64)).toString()
    );

    return { sqrtPrice, liquidity };
}

// Price = (sqrtPrice / 2^64)^2
function whirlpoolXY(sqrtPrice, liquidity) {
    const sqrtP = sqrtPrice.div(Decimal.pow(2, 64));
    const L = liquidity;

    const price = sqrtP.pow(2);
    const x = L.div(sqrtP);
    const y = L.mul(sqrtP);

    return { x, y, price };
}

// --------------------------------------------
// Base normalize
// --------------------------------------------
function normalizeOrcaClmmMetadata(meta) {
    const addr = meta.id || meta.poolAddress || meta.address;
    if (!isValid58(addr)) throw new Error(`Invalid Orca CLMM address: ${addr}`);

    const baseToken = {
        mint: meta.baseToken?.mint || meta.baseMint || null,
        symbol: meta.baseToken?.symbol || 'UNKNOWN',
        decimals: meta.baseToken?.decimals ?? meta.baseDecimals ?? 9,
    };
    const quoteToken = {
        mint: meta.quoteToken?.mint || meta.quoteMint || null,
        symbol: meta.quoteToken?.symbol || 'UNKNOWN',
        decimals: meta.quoteToken?.decimals ?? meta.quoteDecimals ?? 6,
    };

    const { baseDecimals, quoteDecimals } =
        normalizeDecimals(baseToken, quoteToken, baseToken.decimals, quoteToken.decimals);

    let fee = 0;
    if (meta.fee != null) fee = Number(meta.fee);

    return {
        poolAddress: addr,
        poolType: 'clmm',
        dex: 'orca',

        baseToken,
        quoteToken,
        baseDecimals,
        quoteDecimals,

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
// Enrich with live reserves
// --------------------------------------------
async function enrichOrcaClmm(connection, meta) {
    const base = normalizeOrcaClmmMetadata(meta);

    try {
        const state = await fetchOrcaClmmState(connection, base.poolAddress);
        const { x, y, price } = whirlpoolXY(state.sqrtPrice, state.liquidity);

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
        console.warn(`[orcaClmm] Live fetch failed ${base.poolAddress}:`, e.message);
        return base;
    }
}

// --------------------------------------------
// Batch
// --------------------------------------------
async function loadOrcaClmmLivePools(connection, pathJSON = DEFAULT_POOLS_JSON) {
    const meta = loadOrcaClmmMetadata(pathJSON);
    const out = [];
    for (const m of meta) out.push(await enrichOrcaClmm(connection, m));
    return out;
}

module.exports = { loadOrcaClmmLivePools };

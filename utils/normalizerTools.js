// ---------- Pool Normalizer Tools ----------

// ============ HELPERS & CONSTANTS ============
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5KCoW2ZxB6JVqxfBJf3F7TgFvXz7N3GmVf5Y';
const STABLE_MINTS = new Set([
    USDC,
    'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
    '7XSXte1qX7pY6U8z3KX4mYQ8K1g8K1g8K1g8K1g8K1g8K', // USDP

]);

function isSolMint(mint) {
    return mint === SOL_MINT;
}

function isStableMint(mint) {
    return STABLE_MINTS.has(mint);
}

function normalizePool(rawPool, tokenPrices) {
    try {
        const baseMint = rawPool.baseToken?.mint;
        const quoteMint = rawPool.quoteToken?.mint;
        if (!baseMint || !quoteMint) return null;

        const basePriceInfo = tokenPrices[baseMint];
        const quotePriceInfo = tokenPrices[quoteMint];
        if (!basePriceInfo || !quotePriceInfo) return null;

        const baseReserveRaw = rawPool.reserves?.baseReserve || rawPool.xReserve || rawPool.raw?.reserve_x_amount || 0;
        const quoteReserveRaw = rawPool.reserves?.quoteReserve || rawPool.yReserve || rawPool.raw?.reserve_y_amount || 0;
        if (baseReserveRaw <= 0 || quoteReserveRaw <= 0) return null;

        const baseReserveHuman = baseReserveRaw / (10 ** (basePriceInfo.decimals || 9));
        const quoteReserveHuman = quoteReserveRaw / (10 ** (quotePriceInfo.decimals || 6));

        const baseValueUSD = baseReserveHuman * (basePriceInfo.price || 0);
        const quoteValueUSD = quoteReserveHuman * (quotePriceInfo.price || 0);
        const tvlUSD = baseValueUSD + quoteValueUSD;

        return {
            id: rawPool.id,
            dex: rawPool.dex,
            mintA: baseMint,
            mintB: quoteMint,
            symbolA: basePriceInfo.symbol || 'TOKENA',
            symbolB: quotePriceInfo.symbol || 'TOKENB',
            decimalsA: basePriceInfo.decimals || 9,
            decimalsB: quotePriceInfo.decimals || 6,
            reserveA: baseReserveRaw,
            reserveB: quoteReserveRaw,
            tvlUSD: tvlUSD,
            feeRate: rawPool.fee || rawPool.feeRate || 0.003,
            _raw: rawPool
        };

    } catch (e) {
        return null;
    }
}

// ---------- Helper: safe symbol for display ----------
function humanSymbol(pool, side = 'base') {
    try {
        const t = side === 'base' ? pool.baseToken : pool.quoteToken;
        if (t?.symbol) return String(t.symbol);
        const m = t?.mint || '';
        return m.length > 8 ? `${m.substring(0, 6)}...` : m || 'UNK';
    } catch {
        return 'UNK';
    }
}

function registerPoolTokens(pool) {
    const a = pool.baseToken?.mint;
    const b = pool.quoteToken?.mint;

    // Register tokens in global registry
    if (a) {
        if (!this.tokenPrices[a]) {
            this.tokenPrices[a] = {
                decimals: pool.baseToken.decimals || 9,
                symbol: pool.baseToken.symbol || 'UNK'
            };
        }
        if (!isSolMint(a) && !isStableMint(a)) DEFI.add(a);
    }

    if (b) {
        if (!this.tokenPrices[b]) {
            this.tokenPrices[b] = {
                decimals: pool.quoteToken.decimals || 9,
                symbol: pool.quoteToken.symbol || 'UNK'
            };
        }
        if (!isSolMint(b) && !isStableMint(b)) DEFI.add(b);
    }
}

async function populatePricesForPool(pool) {
    try {
        const a = pool.baseToken?.mint;
        const b = pool.quoteToken?.mint;
        if (!a || !b) return;

        const tvl = pool.liquidity?.tvl || 0;
        if (tvl < 1000) return; // Skip low liquidity pools

        // If one side is stable, calculate the other
        if (isStableMint(a) || isStableMint(b)) {
            const stableMint = isStableMint(a) ? a : b;
            const otherMint = isStableMint(a) ? b : a;

            const raw = pool._raw || {};
            const reserveA = Number(raw.reserveA || raw.reserve_x_amount || raw.reserve_x || raw.baseReserve || 0);
            const reserveB = Number(raw.reserveB || raw.reserve_y_amount || raw.reserve_y || raw.quoteReserve || 0);

            if (reserveA > 0 && reserveB > 0) {
                const baseIsStable = isStableMint(a);
                const stableReserve = baseIsStable ? reserveA : reserveB;
                const otherReserve = baseIsStable ? reserveB : reserveA;

                const stableDecimals = this.getTokenDecimals(stableMint);
                const otherDecimals = this.getTokenDecimals(otherMint);

                const stableHuman = stableReserve / (10 ** stableDecimals);
                const otherHuman = otherReserve / (10 ** otherDecimals);

                if (otherHuman > 0) {
                    const price = stableHuman / otherHuman;
                    if (!this.tokenPrices[otherMint]?.price || this.tokenPrices[otherMint].source !== 'live_api') {
                        this.tokenPrices[otherMint] = {
                            ...this.tokenPrices[otherMint],
                            price,
                            source: `${pool.dex}:reserves`
                        };
                    }
                }
            }
        }

        // If one side is SOL, calculate the other
        else if (isSolMint(a) || isSolMint(b)) {
            const solMint = isSolMint(a) ? a : b;
            const otherMint = isSolMint(a) ? b : a;
            const solPrice = this.tokenPrices[solMint]?.price || 143.0;

            const raw = pool._raw || {};
            const reserveA = Number(raw.reserveA || raw.reserve_x_amount || raw.reserve_x || raw.baseReserve || 0);
            const reserveB = Number(raw.reserveB || raw.reserve_y_amount || raw.reserve_y || raw.quoteReserve || 0);

            if (reserveA > 0 && reserveB > 0) {
                const baseIsSol = isSolMint(a);
                const solReserve = baseIsSol ? reserveA : reserveB;
                const otherReserve = baseIsSol ? reserveB : reserveA;

                const solDecimals = this.getTokenDecimals(solMint);
                const otherDecimals = this.getTokenDecimals(otherMint);

                const solHuman = solReserve / (10 ** solDecimals);
                const otherHuman = otherReserve / (10 ** otherDecimals);

                if (otherHuman > 0) {
                    const price = (solHuman * solPrice) / otherHuman;
                    if (!this.tokenPrices[otherMint]?.price) {
                        this.tokenPrices[otherMint] = {
                            ...this.tokenPrices[otherMint],
                            price,
                            source: `${pool.dex}:sol_pair`
                        };
                    }
                }
            }
        }
    } catch (e) {
        // Silent fail - not all pools have reserve data
    }
}

// Validation function for quoting
function validatePoolForQuoting(pool) {
    if (!pool) return false;

    // Check required fields
    if (!pool.id && !pool.poolAddress) return false;
    if (!pool.dex) return false;
    if (!pool.baseToken?.mint || !pool.quoteToken?.mint) return false;

    // Check reserves
    const hasReserves = (pool.xReserve && pool.yReserve) ||
        (pool.reserves?.baseReserve && pool.reserves?.quoteReserve) ||
        (pool.raw?.reserve_x_amount && pool.raw?.reserve_y_amount);

    return hasReserves;
}

// Module exports
module.exports = {
    normalizePool,
    validatePoolForQuoting,
    humanSymbol,
    registerPoolTokens,
    populatePricesForPool,
    isSolMint,
    isStableMint
};
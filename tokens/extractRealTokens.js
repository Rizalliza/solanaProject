/**
 * Extract actual tokens from our pool files
 * This will show us which tokens we really have data for
 */

const fs = require('fs');

function extractTokensFromPools() {
    console.log('🔍 Extracting tokens from real pool data...\n');

    const allTokens = new Set();

    // Check comprehensive pools
    try {
        const comprehensiveData = JSON.parse(fs.readFileSync('output/comprehensive-pools.json', 'utf8'));
        console.log(`📊 Found ${comprehensiveData.length} pools in comprehensive-pools.json`);

        comprehensiveData.forEach(pool => {
            if (pool.tokenA) allTokens.add(pool.tokenA);
            if (pool.tokenB) allTokens.add(pool.tokenB);
            if (pool.raw?.tokenMint0) allTokens.add(pool.raw.tokenMint0);
            if (pool.raw?.tokenMint1) allTokens.add(pool.raw.tokenMint1);
        });
    } catch (e) {
        console.warn('Could not read comprehensive-pools.json:', e.message);
    }

    // Check our generated DEX pools
    ['meteoraRaw-pools.json', 'orcaRaw-pools.json', 'raydiumRaw-pools.json'].forEach(filename => {
        try {
            const poolData = JSON.parse(fs.readFileSync(`output/${filename}`, 'utf8'));
            console.log(`📊 Found ${poolData.length} pools in ${filename}`);

            poolData.forEach(pool => {
                if (pool.tokenA) allTokens.add(pool.tokenA);
                if (pool.tokenB) allTokens.add(pool.tokenB);
                if (pool.raw?.tokenMint0) allTokens.add(pool.raw.tokenMint0);
                if (pool.raw?.tokenMint1) allTokens.add(pool.raw.tokenMint1);
            });
        } catch (e) {
            console.warn(`Could not read ${filename}:`, e.message);
        }
    });

    const uniqueTokens = Array.from(allTokens).filter(token => token && token.length > 20);
    console.log(`\n🎯 Found ${uniqueTokens.length} unique token mints:`);

    uniqueTokens.forEach((token, i) => {
        console.log(`${(i + 1).toString().padStart(3)}: ${token}`);
    });

    return uniqueTokens;
}

// Create a well-known token mapping with commonly used tokens
function createWellKnownTokenMapping() {
    const wellKnownTokens = {
        'So11111111111111111111111111111111111111112': {
            symbol: 'SOL',
            decimals: 9,
            name: 'Wrapped SOL'
        },
        'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': {
            symbol: 'USDC',
            decimals: 6,
            name: 'USD Coin'
        },
        'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': {
            symbol: 'USDT',
            decimals: 6,
            name: 'Tether USD'
        },
        'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': {
            symbol: 'JUP',
            decimals: 6,
            name: 'Jupiter'
        },
        'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v': {
            symbol: 'JupSOL',
            decimals: 9,
            name: 'Jupiter Staked SOL'
        },
        'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': {
            symbol: 'jitoSOL',
            decimals: 9,
            name: 'Jito Staked SOL'
        },
        'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': {
            symbol: 'mSOL',
            decimals: 9,
            name: 'Marinade Staked SOL'
        },
        'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1': {
            symbol: 'bSOL',
            decimals: 9,
            name: 'BlazeStake Staked SOL'
        },
        '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj': {
            symbol: 'stSOL',
            decimals: 9,
            name: 'Lido Staked SOL'
        },
        '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': {
            symbol: 'RAY',
            decimals: 6,
            name: 'Raydium'
        },
        'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE': {
            symbol: 'ORCA',
            decimals: 6,
            name: 'Orca'
        },
        'SRMuApVNdxXokk5GT7XD5cUUgXMBCoAz2LHeuAoKWRt': {
            symbol: 'SRM',
            decimals: 6,
            name: 'Serum'
        },
        'MNDEFzGvMt87ueuHvVU9VcTqsAP5b3fTGPsHuuPA5ey': {
            symbol: 'MNDE',
            decimals: 9,
            name: 'Marinade'
        },
        'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': {
            symbol: 'BONK',
            decimals: 5,
            name: 'Bonk'
        },
        'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3': {
            symbol: 'PYTH',
            decimals: 6,
            name: 'Pyth Network'
        },
        '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4': {
            symbol: 'WIF',
            decimals: 6,
            name: 'dogwifhat'
        }
    };

    return wellKnownTokens;
}

function createUpdatedTokenMapping() {
    console.log('\n🔧 Creating updated token mapping...');

    const realTokens = extractTokensFromPools();
    const wellKnown = createWellKnownTokenMapping();

    const mapping = {};

    realTokens.forEach(mint => {
        if (wellKnown[mint]) {
            mapping[mint] = wellKnown[mint];
            console.log(`✅ ${wellKnown[mint].symbol.padEnd(8)} | ${mint}`);
        } else {
            // Create a placeholder that's more meaningful than "Unknown"
            const shortMint = mint.substring(0, 8);
            mapping[mint] = {
                symbol: `T_${shortMint}`,
                decimals: 6, // Default decimals
                name: `Token ${shortMint}`
            };
            console.log(`❓ T_${shortMint.padEnd(6)} | ${mint}`);
        }
    });

    // Save the mapping
    const content = `/**
 * Token Mapping with Real Pool Tokens
 * Generated on ${new Date().toISOString()}
 * Only includes tokens that exist in our actual pool data
 */

const TOKENS = ${JSON.stringify(mapping, null, 2)};

/**
 * Get token info by mint address
 */
function getTokenInfo(mint) {
    return TOKENS[mint] || null;
}

/**
 * Get symbol for mint (with fallback)
 */
function getSymbol(mint) {
    const token = TOKENS[mint];
    if (token) return token.symbol;
    
    // Fallback for unknown tokens
    return \`TOK_\${mint.substring(0, 6)}\`;
}

/**
 * Get decimals for mint (with fallback) 
 */
function getDecimals(mint) {
    const token = TOKENS[mint];
    if (token) return token.decimals;
    
    // Default decimals
    return 6;
}

/**
 * Get all available tokens
 */
function getAllTokens() {
    return Object.keys(TOKENS);
}

/**
 * Check if token is well-known (has real symbol)
 */
function isWellKnown(mint) {
    const token = TOKENS[mint];
    return token && !token.symbol.startsWith('T_');
}

module.exports = {
    TOKENS,
    getTokenInfo,
    getSymbol,
    getDecimals,
    getAllTokens,
    isWellKnown
};
`;

    fs.writeFileSync('tokens/tokenMapping_realPools.js', content);
    console.log(`\n✅ Updated token mapping saved to tokens/tokenMapping_realPools.js`);
    console.log(`📊 Total tokens: ${Object.keys(mapping).length}`);

    const knownCount = Object.values(mapping).filter(t => !t.symbol.startsWith('T_')).length;
    const unknownCount = Object.values(mapping).filter(t => t.symbol.startsWith('T_')).length;

    console.log(`🎯 Well-known tokens: ${knownCount}`);
    console.log(`❓ Unknown tokens: ${unknownCount}`);

    return mapping;
}

if (require.main === module) {
    createUpdatedTokenMapping();
}

module.exports = { extractTokensFromPools, createUpdatedTokenMapping };

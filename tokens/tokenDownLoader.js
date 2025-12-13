const fs = require('fs').promises;
const { Connection, PublicKey } = require('@solana/web3.js');
const { getMint } = require('@solana/spl-token');

/**
 * Simple token downloader - fetches token decimals and saves to JSON
 */

// Known tokens to start with
const TOKENS = {
    "mint": "4HYb3EBNkQzyGe9Cdzs4zzvJLr3wLm3aDUQ4CVQpqpgi",
    "mint": "4WvjvsZPyN3UjbvaE764fWcfX7Yt3MJVccjKbckbU8dE",
    "mint": "ydyWtpL4PqzDukSme1wrT6abtJtyWBZcWEMiU5yjZ8c",
    "mint": "5RKscjTFgBWSLWtfjuUoKukVtmpsLLRFUDE9FAnrSgy7",
    "mint": "6WEqMQjqDxRqFo2EMHjGiF57i3BCvobFCzUS8xHVX6Nc",
    "mint": "4rLyC89dzAGE3DeWA7r5cCBRScEJZvCZ9SvTRHrETiGx",
    "mint": "3W9DNgAgF6TgRsoLqKUWf8gLo8QRUY4xb9b5YgHGpbQ7",
    "mint": "3W9DNgAgF6TgRsoLqKUWf8gLo8QRUY4xb9b5YgHGpbQ7",
    "mint": "3W9DNgAgF6TgRsoLqKUWf8gLo8QRUY4xb9b5YgHGpbQ7",
    "mint": "3W9DNgAgF6TgRsoLqKUWf8gLo8QRUY4xb9b5YgHGpbQ7",
    "mint": "6fm3LgYoHbFJn5sJbjmkkZkU3RWSRup3koVfrk2GTFhZ",
    "mint": "6fkrttpqY4MhJBB2AeKMLKyQhsAhFL6eBrsL7TqH4bCU",
    "mint": "2rFfrEeN9e9pwqbUN6f773pnT9hHBefmshYfhG7V6Ygy",
    "mint": "4qfTiH1keHUzzPypJxDQioc92qkuaawaGVmDM5M5MpeT",
    "mint": "3tunJcrZThhF1smY7HmQxypsxWZkGZLco7AH2qvWSrZE",
    "mint": "2s2XyBa8fe43dwikuCbQoBc8rDHsaTRD1AdoidhYW2yv",
    "mint": "4MxmaRCL3m5Tx87cs3U2tBR8NFJ3ieFmbBVbC1WxaHp5",
    "mint": "4rD5eHP62ZnQUd1Rrj13rYvU4ma3fNwearsVbsEA3vrS",
    "mint": "3w3k5tTaUZJMb3rV1jwXQ1UvHmwogqABf9SZm85rfsn8",
    "mint": "3KfML8pF62ikzsvJJLAxv4bQR8G1MeY9aeFxxB3zdxrf",
    "mint": "9gY4zHfkMpXntf6kBh8eh9T6CTsTPikC9fjZLqqF78M",
    "mint": "srYvdJBqpWTZNGAr97keQBcp3RUjo2Tig8tQrujTkfB",
    "mint": "2joP3X6av1LfPxNCzfKcbQL8GwFsmJ22BJJc9NiLmgzG",
    "mint": "7f7BEbGwejABCFn8seqGyEq9FGrXRd1zq2etaiWhTmc1",
    "mint": "6oQQUxqoQyN3LLD5NydsgQRrMxedGQKng6L2mx9sBSA9",
    "mint": "7m8duCVF1puD7W72j27WQhEyHu2DpXmrgEMU7STHkkQ9",
    "mint": "7HhbfwV2oa3JiHJq7uvo3LJmYuBZmx1vNVLuhwmMWEWb",
    "mint": "4ukGBfcxpWPAehZ755BM5vm6fdK3fN46ABnsGzy4hmuD",
    "mint": "7fnbQfX8R9MNE9DeZ8MuM6svASporv71hSLmbLeLSSbW",
    "mint": "2qu6mbz9DzGDrjD94XaFYivFVgz2FARRHFceC7XYT9pz",
    "mint": "8CzKn8mpEHV8QxRvDvM39pzyVab7QZvztCQCTkErMihj",
    "mint": "8GZTnkJ4JRXft2buxM8eCKp3xdE3tH5JLQA2HePtbJTg",
    "mint": "55KUkunWAFCHc6jybBHeK3VDXKBBcg9LE5wzexi1kbwp",
    "mint": "6v2iCsdLsZhp8Now5GKNHN3DKXyQ4HRFHLLxvkcWbvfP",
    "mint": "7yR36cxBL4eYWNLfMsY42pbai4pfrzEM2GQ5wUTWymuo",
    "mint": "8pNcL5t3WLMqZoWoXCi4aUSibYn5qKsGztBFHpA1tKe3",
    "mint": "72tzDsEdZwaKyFjdpQjqpgjufVsJjsDcJvJNWmq8wULe",
    "mint": "3ntVFyAN4MqPGhPcG46USFc4hyv83zJFnfUfCPGLcygg",
    "mint": "9FNC7216g6s2baFAEgDpLe6eqAbHhpebvHhQRqb2ASaT",
    "mint": "6xThAHYnkoodLGfJQ2MdPThYCNF4pzsxLpFCrMLK8DQR",
    "mint": "7WErKGEUiB61M7j4D3YYgSNoTbv9b66WpyPevLYvA711",
    "mint": "8bEp7oMK4bHr3PnrP6YJPXokEHbdcnNvVUsSGpqny5fi",
    "mint": "9fFTieE2ZjAHvD5DWUC2wVNLGxPSL3WGvJJwZ5mjaofc",
    "mint": "3LU7gdwTpdXXj9NWuyHZa8EDbMT9f6LQVQQRRB7dNPE5",
    "mint": "6i3jHGrTurbZ7J4UaVQNgkA2KyyUWp2phs9vvUGgqUVZ",
    "mint": "9E1CPYvePPRgEjuNsUvYJKCbzqc8YqpKKqupSYTuHtSF",
    "mint": "2rAKBaav5BJzkKpCMMWvELjfGfCEZqLafCSpC2WrcFJC",
    "mint": "21eSjfzkNUPzFDNirCTLKR7GdoRkGJ68t9D9aci7RGs2",
    "mint": "96zWJGXeT1Gxx4aq5Qa5BRyGmHcryAwTf2HqhrxiGpfB",
    "mint": "3okCcs9DmfYGS22tWhrFbemJAC6G7r2mCLuTaVuQLfXu",
    "mint": "9sFQC4rSTrj7ayq6Defn5J4P5Sj3Q96wBasVrJQggv2H",
    "mint": "7PoRUvaUhcpBqETVE3jwwjq614dS5oCm96baapG6rCAf",
    "mint": "379vdxEDnSTouZd5TVC24hyPu4EBDhnNWitPRw7nww28",
    "mint": "2wDUZ25wYHngAp4gZbYiLnjXrRNwn5fDERMMnn8bds6a",
    "mint": "A6Biq4ygeC56B1Pwn5yeRTWm8SdpaKs2geRna9N2bE4f",
    "mint": "A6BeUCXMMbrf6BVUSuKZ8nGTwo8yV5MP4J5qMGjcm2Pn",
    "mint": "3EpXaZYYAJoKzzSEXahbdyBTPahZJZztRVWiTD3yuRdU",
    "mint": "ADPuTGXNehq4BB865CJLYcYRyaEFTPnDjPfSXm18myX8",
    "mint": "2CP5J36LrfRgHqMU8K22yujTEzKn4GqNB6BNzi726UeW",
    "mint": "5WRpS8bJDPPEKJzkwc1w88KSt6xibLQUkymsdTzn9MvZ",
    "mint": "9MyPRW96GTwq7MwPHNP1S3YZBeGRpQ4HxZRapp3WcN3q",
    "mint": "2KUmbzX9NB7aW1E588oGojwZ1Pbj5Ba1bcKtTpJTfKAH",
    "mint": "5wuNHiR2SvW5Dztv9Z9vKThXf3skFYMaNu44WfVD4LhE",
    "mint": "87Z1DVTmDzZ3ChtwwqYGi2Fj3rYQoSbJ9R9AWsi7q5Uo",
    "mint": "3eaL2RuBR55HuXefD8LTT4NyjVtwPwV3mnf21tNHHfX6",
    "mint": "2H4JeRP9AsovMRA7yyrbjrQAix9gFuLiKgmDDAoZa9rS",
    "mint": "5xyuSdHNzb2D1SWns96eaa17ngZdad427JnKzruGVjyd",
    "mint": "AX51QcxDboQF6mqv9Yz7T87EdpFTD5oNL4iq8cynVa1P",
    "mint": "2drAZumXwwaG5jfwDKs7kWX2tmt3tuRhLeF9c5SFyU1r",
    "mint": "269NnY81UPBVFi4ASkYM9EiMgAtPvnBGgrU3SRtQdtzp",
    "mint": "AVRsmY1aWaewcrJPdhJZQwn3eRkqpNiA2DffZrojdLjk",
    "mint": "AWwrXr93GtjXH73FiN5ugymHQhGEndUth85aqGECotAq",
    "mint": "5b6ZLHkYzr51YT9sSBXva3STrZNH2S1KhgNcf6ySt4eF",
    "mint": "8efbfuCbuWGFL7oNwjr7yFdg1GNaJCBBWByxHSJxsUUi",
    "mint": "7Mi4bC1Teavq3GwQ89gUfdzQPaaLG1yKLPYkveUPUrjb",
    "mint": "sa9eUXEwmqWCXLQ9ViiQnpZ5J8VVnu3ZgwiTLjhUZeK",
    "mint": "5sQZ8tPFXwV4GdGSg2kQTbiypwV4tHikyPD1TpDjh61S",
    "mint": "AZBAKzTYBo2wn7UotLWAdsyEUcWFzQYywChTYNB9MJtS",
    "mint": "39Cnw95z1pNsw2Rp6FVs7qfhz1LiisCmVzysqSud8htD",
    "mint": "4eU7AXscQ4pU7dFVKpfSygi98cj8mCBFhgUMowE2uqXz",
    "mint": "2wEWJkU7AuZZk4n2JathwaRv3X3MAtwPEKXTPVqDBHyD",
    "mint": "8deg7SXSkk6S6FLzgv46CCR5nLDNK69Xt3gd94Ydip1a",
    "mint": "3Z9sSwsEaLhtvhasMG8UHtEyqdG7PqcH7RACitRxyggJ",
    "mint": "42nF6LYgDp9bSfvi8cU1G3rB4k4Yq8wPt9kd9LUG8MC4",
    "mint": "26R1BGRfy8c7ft7EG44HP7wFEu2paaoFRAkjf5Tsp82u",
    "mint": "s5E77zuRMN7nvSC2ZnUqXy9WuQmDi9s53cSz9X4TJyp",
    "mint": "8fqTZd69yEbsoSixxadZSSjDukTijA4Lux4Pfviujxvk",
    "mint": "9b6Rga9K4p4dPYVZs2a5GFpgAxowpXeLZPHtjF6xjkcf",
    "mint": "7kCSCGmwtAbwJuuteDcmNH1775be7XqfTK9qLNwhBjQq",
    "mint": "MdocKf8pBr56kJE49BcZm3rxupfrePVLc9kttYqhAJP",
    "mint": "4xV21vjqerqrKgXxkShfFa7b9ZL82sKkwCDFbG89zMTf",
    "mint": "4daJMfjeDtkHbrUyjH31z2pYJRH1To4aWP82F3uEp1UE",
    "mint": "3RgCtLRnKA4WycQeNyM6bQSeGpi4KpfKVCD9gjPKPxxg",
    "mint": "AuEWV6Mry2auv3aziUbiN8Z81Z9DaSUtikjTPv9P2KPD",
    "mint": "At3vNhx5cRAsdo27gkKAJvNTULptWE1FnN3Lf4oFdbq3",
    "mint": "5dsDDXsPPQ4ox7yCncrQwpyBidpbGyafvRGaKUhbuPVS",
    "mint": "7BYm7Z1GsjezrvbWL6NcqJdAJ1Fg5KkfCKANH24HrUan",
    "mint": "B21C2Q8w7xS1hn8UBVJfqYoMyTy1YzfgER3hJxdTv1We",
};

/**
 * Fetch token decimals from chain
 */
async function fetchTokenDecimals(connection, mintAddress) {

    try {
        const mintPubkey = new PublicKey(mintAddress);
        const mintInfo = await getMint(connection, mintPubkey);
        return Number(mintInfo.decimals);
    } catch (error) {
        console.error(`Failed to fetch ${mintAddress.slice(0, 8)}...: ${error.message}`);
        return null;
    }
}

/**
 * Fetch tokens from popular DEXes
 */
async function fetchDexTokens() {
    const tokens = new Map();

    console.log('\n📥 Fetching tokens from DEXes...\n');

    try {
        // Fetch from Raydium
        console.log('🔵 Fetching Raydium tokens...');
        const raydiumResponse = await fetch('https://api.raydium.io/v2/sdk/token/raydium.mainnet.json');
        if (raydiumResponse.ok) {
            const raydiumData = await raydiumResponse.json();
            if (Array.isArray(raydiumData.tokens)) {
                raydiumData.tokens.forEach(token => {
                    if (token.address && token.decimals !== undefined) {
                        tokens.set(token.address, {
                            symbol: token.symbol,
                            name: token.name,
                            decimals: token.decimals,
                            source: 'raydium'
                        });
                    }
                });
                console.log(`✅ Loaded ${raydiumData.tokens.length} Raydium tokens`);
            }
        }
    } catch (e) {
        console.warn('⚠️  Raydium fetch failed:', e.message);
    }

    try {
        // Fetch from Jupiter
        console.log('🟣 Fetching Jupiter tokens...');
        const jupiterResponse = await fetch('https://token.jup.ag/strict');
        if (jupiterResponse.ok) {
            const jupiterData = await jupiterResponse.json();
            if (Array.isArray(jupiterData)) {
                jupiterData.forEach(token => {
                    if (token.address && token.decimals !== undefined) {
                        if (!tokens.has(token.address)) {
                            tokens.set(token.address, {
                                symbol: token.symbol,
                                name: token.name,
                                decimals: token.decimals,
                                source: 'jupiter'
                            });
                        }
                    }
                });
                console.log(`✅ Loaded ${jupiterData.length} Jupiter tokens`);
            }
        }
    } catch (e) {
        console.warn('⚠️  Jupiter fetch failed:', e.message);
    }

    return tokens;
}

/**
 * Main downloader
 */
async function downloadTokenDecimals() {
    console.log('\n╔════════════════════════════════════════════════════════╗');
    console.log('║         TOKEN DECIMALS DOWNLOADER                     ║');
    console.log('╚════════════════════════════════════════════════════════╝\n');

    try {
        // Create connection
        const connection = new Connection(
            process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
            'confirmed'
        );

        console.log(`📡 Connected to: ${connection.rpcEndpoint}\n`);

        // Fetch tokens from DEXes
        const tokens = await fetchDexTokens();

        console.log(`\n📊 Total unique tokens found: ${tokens.size}`);

        // Build decimals object
        const tokenDecimals = {};

        // Add known tokens first
        for (const [mint, decimals] of Object.entries(TOKENS)) {
            tokenDecimals[mint] = decimals;
        }

        // Add fetched tokens
        for (const [mint, tokenData] of tokens.entries()) {
            tokenDecimals[mint] = tokenData.decimals;

        }


        console.log(`\n💾 Preparing to save ${Object.keys(tokenDecimals).length} token decimals...\n`);

        // Ensure output directory exists
        await fs.mkdir('./output', { recursive: true });

        // Save as JSON
        const jsonPath = './output/solanaTokens.json';
        await fs.writeFile(
            jsonPath,
            JSON.stringify(tokenDecimals, null, 2),
            'utf-8'
        );
        console.log(`✅ Saved JSON: ${jsonPath}`);

        // Save as JS module
        //const jsContent = 

        module.exports = {
            tokenDecimals,

        };



        `

        
/**
 * Token Decimals Configuration
 * Auto-generated: ${new Date().toISOString()}
 * Total tokens: ${Object.keys(tokenDecimals).length}
 */

const TOKEN_DECIMALS = ${JSON.stringify(tokenDecimals, null, 4)};

function getTokenDecimals(mint) {
    return TOKEN_DECIMALS[mint] || null;
}

function hasTokenDecimals(mint) {
    return mint in TOKEN_DECIMALS;
}

module.exports = {
    TOKEN_DECIMALS,
    getTokenDecimals,
    hasTokenDecimals
};
`;


        const jsPath = './config/tokenDecimal.js';
        await fs.mkdir('./config', { recursive: true });
        await fs.writeFile(jsPath, jsContent, 'utf-8');
        console.log(`✅ Saved JS module: ${jsPath}`);

        // Show sample
        console.log(`\n📋 Sample tokens:`);
        const sample = Object.entries(tokenDecimals).slice(0, 5);
        sample.forEach(([mint, decimals]) => {
            const tokenInfo = tokens.get(mint);
            console.log(`   ${mint.slice(0, 8)}... → ${decimals} decimals ${tokenInfo ? `(${tokenInfo.symbol})` : ''}`);
        });

        console.log(`\n✅ Download complete! Files saved to ./output/ and ./config/`);

    } catch (error) {
        console.error('\n❌ Error:', error.message);
        process.exit(1);
    }
}

// Run
if (require.main === module) {
    downloadTokenDecimals()
        .then(() => process.exit(0))
        .catch(err => {
            console.error(err);
            process.exit(1);
        });
}

module.exports = { downloadTokenDecimals };

// node tokens/tokenDownLoader.js
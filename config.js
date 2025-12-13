// config.js
module.exports = {
    HELIUS_ENDPOINT: process.env.HELIUS_ENDPOINT || process.env.HELIUS_RPC || null,
    HELIUS_API: process.env.HELIUS_API || null,
    QUIKNODE_RPC: process.env.QUIKNODE_RPC_ENDPOINT || process.env.QUICKNODE_RPC || null,
    QUIKNODE_WS: process.env.QUIKNODE_WS || null,
    // runtime tuning
    RPC_COMMITMENT: 'confirmed',
    POOL_DISCOVERY_LIMIT: 2000
};

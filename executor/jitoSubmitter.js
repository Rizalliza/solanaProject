// jitoSubmitter.js
// CommonJS - Jito bundle helper with safe fallback to connection.sendTransaction
//
// Usage examples shown at the bottom.
//
// Expects to be used with your atomicTransactionBuilder or swap executor that returns
// a VersionedTransaction (signed or unsigned) and an array of signers.
//
// NOTE: jito-js-rpc integration is optional. If the package is installed and exposes
// a sendBundle/sendSignedBundle API the helper will try to use it. Otherwise it will
// fall back to standard RPC submission through connection.sendRawTransaction.
//
// Environment variables (optional):
//  - JITO_RPC_URL         : HTTP(S) endpoint for Jito bundle submission (if not using jito-js-rpc)
//  - JITO_AUTH_TOKEN      : Authorization token for that endpoint (if required by provider)
//
// Security note: never commit private keys to source. Keep payer Keypair secure.

const { Transaction, VersionedTransaction } = require('@solana/web3.js');
const bs58 = require('bs58');
const fetch = require('node-fetch'); // ensure available; or replace with axios if you prefer

// Try to load optional modules
let jitoRpcLib = null;
try {
  jitoRpcLib = require('jito-js-rpc'); // optional, may not be installed
} catch (e) {
  // not installed - we will fall back
  jitoRpcLib = null;
}

const path = require('path');
let atomicBuilder = null;
try {
  atomicBuilder = require(path.join(__dirname, 'atomicTransactionBuilder.js'));
} catch (e) {
  // atomicTransactionBuilder not present; caller must provide tx object
  atomicBuilder = null;
}

/**
 * Signs a VersionedTransaction with the given signer Keypairs (payer + additional).
 * Returns serialized signed transaction (Buffer).
 */
async function signAndSerializeTransaction({ connection, tx, signers = [], payerKeypair }) {
  // tx can be a VersionedTransaction or Transaction
  if (!tx) throw new Error('tx is required');

  // If the tx is already signed (has signatures), assume caller handled signing
  // Otherwise, sign using provided signers.
  if (tx instanceof VersionedTransaction) {
    // ensure we have payerKeypair and other signers
    if (!payerKeypair && (!Array.isArray(signers) || signers.length === 0)) {
      throw new Error('No signer available to sign VersionedTransaction');
    }
    // sign
    const signingKeypairs = [];
    if (payerKeypair) signingKeypairs.push(payerKeypair);
    for (const s of signers || []) {
      if (s && s.secretKey) signingKeypairs.push(s);
    }
    // Sign transaction
    tx.sign(signingKeypairs);
    const serialized = tx.serialize();
    return serialized;
  } else {
    // legacy Transaction
    const legacyTx = tx;
    if (payerKeypair) legacyTx.feePayer = payerKeypair.publicKey;
    // partialSign for additional signers
    for (const s of signers || []) {
      legacyTx.partialSign(s);
    }
    if (payerKeypair) legacyTx.sign(payerKeypair);
    const serialized = legacyTx.serialize();
    return serialized;
  }
}

/**
 * prepareBundleForRoute
 * - routePlan: your route/best candidate structure (contains per-hop swap instruction descriptions)
 * - builderOptions: { connection, payerKeypair, buildSwapIxForPool (optional), atomicBuilderArgs }
 *
 * Returns:
 *  {
 *    tx: VersionedTransaction OR Transaction (unsigned if builder didn't sign),
 *    signers: [Keypair...], // signers required to sign tx
 *    payerKeypair
 *  }
 *
 * This function attempts to use your local atomicTransactionBuilder if present.
 * If atomicBuilder is not available, callers must provide `builderOptions.buildSwapIxForPool`
 * which should return an Instruction or array of Instructions per hop.
 */
async function prepareBundleForRoute({ routePlan, builderOptions = {} }) {
  const { connection, payerKeypair, buildSwapIxForPool, atomicBuilderArgs = {} } = builderOptions || {};

  // If atomicTransactionBuilder is present and exposes toVersionedTransaction or buildAtomicTransaction
  if (atomicBuilder && typeof atomicBuilder.buildAtomicTransaction === 'function') {
    // atomicBuilder should return { tx: VersionedTransaction, signers: [] }
    const built = await atomicBuilder.buildAtomicTransaction({ routePlan, connection, payerKeypair, ...atomicBuilderArgs });
    return built;
  }

  // Otherwise, assemble a VersionedTransaction from instructions built by buildSwapIxForPool
  if (typeof buildSwapIxForPool !== 'function') {
    throw new Error('No atomic builder available and buildSwapIxForPool not provided');
  }

  const { TransactionMessage, VersionedTransaction } = require('@solana/web3.js');

  // Build list of instructions for callback / swap
  const allIxs = [];
  const requiredSigners = [];

  for (const hop of routePlan.hops || routePlan.orientedPools || []) {
    const ixOrIxs = await buildSwapIxForPool(hop, builderOptions);
    if (Array.isArray(ixOrIxs)) allIxs.push(...ixOrIxs);
    else if (ixOrIxs) allIxs.push(ixOrIxs);
  }

  // Build a versioned message
  const messageV0 = new TransactionMessage({
    payerKey: payerKeypair.publicKey,
    recentBlockhash: (await connection.getLatestBlockhash()).blockhash,
    instructions: allIxs
  }).compileToV0Message();

  const tx = new VersionedTransaction(messageV0);

  return { tx, signers: requiredSigners, payerKeypair };
}

/**
 * submitBundle
 * - Tries these options in order:
 *   1) If jito-js-rpc is installed and exposes a sendBundle/sendSignedBundle API, use it.
 *   2) If JITO_RPC_URL provided, POST signed tx bytes to the URL (some providers accept this form).
 *   3) Fallback to connection.sendRawTransaction(serializedTx).
 *
 * Options:
 *  {
 *    connection,              // web3.Connection (required for fallback)
 *    payerKeypair,            // Keypair used to sign
 *    tx,                      // VersionedTransaction or Transaction (required)
 *    signers: [],             // additional signers if needed
 *    useJito: true/false,     // prefer jito if true
 *    jitoRpcUrl: process.env.JITO_RPC_URL,
 *    jitoAuthToken: process.env.JITO_AUTH_TOKEN,
 *    jitoOptions: {}          // forwarded to jito library if present
 *  }
 *
 * Returns: result object describing submission and provider response.
 */
async function submitBundle({ connection, payerKeypair, tx, signers = [], useJito = true, jitoRpcUrl = process.env.JITO_RPC_URL, jitoAuthToken = process.env.JITO_AUTH_TOKEN, jitoOptions = {} } = {}) {
  if (!tx) throw new Error('tx required');

  // Sign + serialize
  const serialized = await signAndSerializeTransaction({ connection, tx, signers, payerKeypair });

  // 1) try jito-js-rpc if installed
  if (useJito && jitoRpcLib) {
    try {
      // jito-js-rpc packages have differing APIs across versions.
      // Try a variety of sensible method names.
      const JitoClient = jitoRpcLib.default || jitoRpcLib.JitoRpcClient || jitoRpcLib.JitoClient || jitoRpcLib;
      let clientInstance;
      if (typeof JitoClient === 'function') {
        clientInstance = new JitoClient({ url: jitoRpcUrl, auth: jitoAuthToken, ...jitoOptions });
      } else if (typeof JitoClient === 'object') {
        clientInstance = JitoClient;
      } else {
        clientInstance = null;
      }

      if (clientInstance) {
        // try common methods
        if (typeof clientInstance.sendBundle === 'function') {
          const b64 = serialized.toString('base64');
          const sendRes = await clientInstance.sendBundle({ txs: [b64], options: jitoOptions });
          return { provider: 'jito-js-rpc', method: 'sendBundle', response: sendRes };
        } else if (typeof clientInstance.submitBundle === 'function') {
          const b64 = serialized.toString('base64');
          const sendRes = await clientInstance.submitBundle([b64], jitoOptions);
          return { provider: 'jito-js-rpc', method: 'submitBundle', response: sendRes };
        } else if (typeof clientInstance.sendAndConfirmBundle === 'function') {
          const b64 = serialized.toString('base64');
          const sendRes = await clientInstance.sendAndConfirmBundle([b64], jitoOptions);
          return { provider: 'jito-js-rpc', method: 'sendAndConfirmBundle', response: sendRes };
        }
      }
      // else fallthrough to HTTP path
    } catch (e) {
      // fallthrough to other methods
      console.warn('jito-js-rpc integration failed, will fallback:', e.message || e);
    }
  }

  // 2) try direct HTTP POST to provided JITO_RPC_URL (note: provider-specific)
  if (useJito && jitoRpcUrl) {
    try {
      // Common provider may accept JSON { transactions: [base64tx] } or {tx: base64}
      const b64 = serialized.toString('base64');

      // Prefer a JSON payload that many providers accept; adjust if your provider docs differ.
      const payload = { transactions: [b64] };

      const headers = {
        'Content-Type': 'application/json'
      };
      if (jitoAuthToken) headers['Authorization'] = `Bearer ${jitoAuthToken}`;

      const resp = await fetch(jitoRpcUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        timeout: 30_000
      });

      const body = await resp.text();
      let json = null;
      try { json = JSON.parse(body); } catch (e) { json = body; }
      return { provider: 'http', url: jitoRpcUrl, status: resp.status, body: json };
    } catch (e) {
      console.warn('HTTP Jito submit failed, falling back:', e.message || e);
    }
  }

  // 3) fallback to connection.sendRawTransaction
  if (connection) {
    try {
      const sig = await connection.sendRawTransaction(serialized, { skipPreflight: false });
      const conf = await connection.confirmTransaction(sig, 'confirmed');
      return { provider: 'solana-rpc', signature: sig, confirmation: conf };
    } catch (e) {
      return { provider: 'solana-rpc', error: e.message || String(e) };
    }
  }

  throw new Error('No submission method available (no connection, no jito endpoint)');
}

/**
 * Convenience helper: builds, optionally signs, and submits an atomic bundle for a route
 * - routePlan: route plan object used by your builder
 * - opts: { connection, payerKeypair, useJito, jitoRpcUrl, buildSwapIxForPool, atomicBuilderArgs, signers }
 */
async function buildAndSubmit({ routePlan, opts = {} }) {
  const { connection, payerKeypair } = opts;
  const built = await prepareBundleForRoute({ routePlan, builderOptions: opts });
  // built: { tx, signers, payerKeypair }
  const result = await submitBundle({
    connection,
    payerKeypair: built.payerKeypair || payerKeypair,
    tx: built.tx,
    signers: built.signers || [],
    useJito: opts.useJito !== undefined ? opts.useJito : true,
    jitoRpcUrl: opts.jitoRpcUrl || process.env.JITO_RPC_URL,
    jitoAuthToken: opts.jitoAuthToken || process.env.JITO_AUTH_TOKEN,
    jitoOptions: opts.jitoOptions || {}
  });
  return result;
}

module.exports = {
  prepareBundleForRoute,
  submitBundle,
  buildAndSubmit,
  signAndSerializeTransaction
};

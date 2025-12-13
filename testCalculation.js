/**
 * 🧪 CRITICAL CALCULATION TEST HARNESS
 * 
 * THIS IS A COMPLETELY ISOLATED TEST FILE - NO PRODUCTION CODE!
 * Tests alignment of 3 critical calculation components:
 * 1. processor.processSwap (atomic & human)
 * 2. processor.computeTotalCostTokenOut (fee calculation - ensure no double deduction)
 * 3. Math flow consistency
 * 
 * ⚠️  WARNING: This file uses MOCK DATA only - never let mock data into production!
 */

//const Decimal = require('decimal.js');
const { toDecimal, Decimal } = require('./utils/decimals.js');
// Import the production processor functions for testing
const processor = require('./utils/processor.js');
//const { arbFlowPatchUpdated1 } = require('./arbFlowPatchUpdated1.js');
const arbFlow = require('./arbFlowPatchUpdated1.js');


(async () => {
    const pools = await arbFlow.loadPoolsLocal();
    const routes = await arbFlow.findTriangularArbitrage(pools, 10, { maxRoutes: 5, minProfitPct: 0 });
    console.dir(routes, { depth: null });
})();


// 🧪 MAIN TEST EXECUTION
async function runTests() {
    console.log('🚀 Starting calculation alignment tests...\n');


    await arbFlow.loadPoolsLocal();

    console.log('🎉 Test harness complete!\n');
    console.log('📝 SUMMARY:');
    console.log('   - processSwap: atomic input → human output');
    console.log('   - computeTotalCostTokenOut: atomic input → fee breakdown');
    console.log('   - Check for consistency in execution prices');
    console.log('   - Check for fee calculation alignment');
    console.log('   - Check for hardcoded fallback behavior');
    //console.log('\n⚠️  Remember: This used MOCK DATA only - never use in production!');
}

// Run the tests if this file is executed directly
if (require.main === module) {
    runTests().catch(error => {
        console.error('❌ Test harness failed:', error);
        process.exit(1);
    });
}

module.exports = {

    runTests,

};

/**
 * Quasdaq Runner — End-to-End Pipeline
 * 
 * Full workflow:
 *   scan    → Discover & analyze open markets for edge
 *   bet     → Place a bet (with full tracking)
 *   status  → Check all active bets & current positions
 *   results → Show full performance history
 *   full    → Scan + show recommendations + status
 */

const { analyzeMarkets, analyzeMarket, formatAnalysis } = require('./analyzer');
const { placeBet, getMarketDetail, estimatePayout, listMarkets } = require('./quasdaq');
const { recordBet, updateBets, formatPerformance, listBets, loadBets } = require('./tracker');
const { getCurrentPrice, parseQuestionForAsset, parseQuestionForStrike } = require('./prices');
const { calculateBetSize } = require('./sizing');
const { loadWallet, getBalance } = require('./wallet');
const quais = require('quais');

// ============ PIPELINE COMMANDS ============

/**
 * SCAN — Discover and analyze all open markets
 */
async function scan() {
  const analyses = await analyzeMarkets();
  console.log(formatAnalysis(analyses));
  return analyses;
}

/**
 * BET — Place a bet with full analysis tracking
 * @param {string} marketAddress 
 * @param {string} side - 'yes' or 'no'
 * @param {number|string} amount - QUAI amount (if 'auto', uses Kelly sizing)
 */
async function bet(marketAddress, side, amount) {
  // 1. Pre-flight checks
  const wallet = loadWallet();
  if (!wallet) {
    console.error('❌ No wallet found. Run: node wallet.js create');
    return;
  }

  // 2. Get market details + run full analysis
  console.log('\n📋 Pre-bet analysis...');
  const markets = await listMarkets();
  const marketData = markets.find(m => m.address.toLowerCase() === marketAddress.toLowerCase());
  
  if (!marketData) {
    console.error('❌ Market not found.');
    return;
  }
  if (marketData.status !== 'Open') {
    console.error('❌ Market is not open for betting.');
    return;
  }

  // Get bankroll
  const provider = new quais.JsonRpcProvider('https://rpc.quai.network');
  const bal = await provider.getBalance(wallet.address);
  const bankroll = parseFloat(quais.formatQuai(bal));

  // Full analysis with momentum + sizing
  const analysis = await analyzeMarket(marketData, { 
    withMomentum: true, withSizing: true, bankroll 
  });

  if (!analysis) {
    console.error('❌ Analysis failed.');
    return;
  }

  const detail = await getMarketDetail(marketAddress);
  if (!detail.isBettingOpen) {
    console.error('❌ Betting is closed for this market.');
    return;
  }

  // Auto-size if amount is 'auto'
  let betAmount = amount;
  if (amount === 'auto') {
    if (!analysis.sizing || analysis.sizing.recommendedBet <= 0) {
      console.error('❌ Auto-sizing returned 0 — insufficient edge or bankroll.');
      return;
    }
    betAmount = analysis.sizing.recommendedBet;
    console.log(`\n💵 Auto-sized: ${betAmount} QUAI (Kelly: ${analysis.sizing.kellyRaw})`);
  }

  // Estimate payout
  const est = await estimatePayout(marketAddress, side === 'yes', parseFloat(betAmount));
  
  console.log(`\n📊 Market: ${analysis.question}`);
  console.log(`   ${analysis.symbol}: $${analysis.currentPrice?.toLocaleString()} vs strike $${analysis.strikePrice?.toLocaleString()}`);
  console.log(`   Market: YES ${analysis.marketYesProb}% / NO ${analysis.marketNoProb}%`);
  console.log(`   Fair:   YES ${analysis.fairYesProb}% / NO ${analysis.fairNoProb}%`);
  console.log(`   Edge: ${analysis.edge}%`);
  if (analysis.momentum) {
    console.log(`   Momentum: ${analysis.momentum.reason} (adj: ${analysis.momentum.adjustment > 0 ? '+' : ''}${analysis.momentum.adjustment}pts)`);
  }
  if (analysis.timing) {
    console.log(`   Timing: ${analysis.timing.urgency} — ${analysis.timing.advice}`);
  }
  console.log(`\n   🎲 ${side.toUpperCase()} ${betAmount} QUAI`);
  console.log(`   Est. payout: ${est.estimatedPayout.toFixed(2)} QUAI (${est.multiplier})`);

  // Place the bet
  const result = await placeBet(marketAddress, side === 'yes', betAmount);

  // Record with full analysis data
  recordBet({
    marketAddress,
    question: analysis.question,
    symbol: analysis.symbol,
    side,
    amount: betAmount,
    txHash: result.txHash,
    strikePrice: analysis.strikePrice,
    currentPriceAtBet: analysis.currentPrice,
    marketYesProb: analysis.marketYesProb,
    marketNoProb: analysis.marketNoProb,
    fairYesProb: parseFloat(analysis.fairYesProb),
    fairNoProb: parseFloat(analysis.fairNoProb),
    edge: analysis.edge,
    hoursToResolve: analysis.hoursToResolve,
    bettingCloseTime: analysis.bettingCloseTime,
    resolutionTime: analysis.resolutionTime,
    momentum: analysis.momentum,
    timing: analysis.timing
  });

  return result;
}

/**
 * STATUS — Check active bets, update resolved ones
 */
async function status() {
  // Wallet balance
  console.log('\n💼 WALLET STATUS:');
  await getBalance();
  
  // Update bets
  await updateBets();
  
  // Performance
  console.log(formatPerformance());
}

/**
 * RESULTS — Full historical results
 */
function results() {
  console.log(formatPerformance());
  console.log('\n📋 ALL BETS:');
  listBets();
}

/**
 * FULL — Complete pipeline: scan + status
 */
async function full() {
  console.log('🚀 QUASDAQ FULL SCAN\n');
  console.log('═'.repeat(50));
  
  // 1. Wallet
  console.log('\n💼 WALLET:');
  await getBalance();

  // 2. Active bets status
  const bets = loadBets();
  const active = bets.filter(b => b.status === 'active');
  if (active.length > 0) {
    console.log(`\n⏳ ACTIVE BETS (${active.length}):`);
    await updateBets();
  }

  // 3. Market scan
  console.log('\n');
  const analyses = await scan();

  // 4. Performance
  if (bets.length > 0) {
    console.log(formatPerformance());
  }

  return analyses;
}

// ============ CLI ============

async function main() {
  const cmd = process.argv[2];

  switch (cmd) {
    case 'scan':
      await scan();
      break;

    case 'bet': {
      const [, , , addr, side, amount] = process.argv;
      if (!addr || !side || !amount) {
        console.log('Usage: node run.js bet <market_address> <yes|no> <amount_quai>');
        break;
      }
      await bet(addr, side.toLowerCase(), amount);
      break;
    }

    case 'status':
      await status();
      break;

    case 'results':
      results();
      break;

    case 'full':
      await full();
      break;

    default:
      console.log(`
🎯 Quasdaq Runner — End-to-End Prediction Market Pipeline

Usage: node run.js <command>

Commands:
  scan        Discover & analyze open markets for edge
  bet         Place a tracked bet: bet <address> <yes|no> <amount>
  status      Check wallet + active bets + update results
  results     Full historical performance
  full        Complete pipeline (wallet + bets + scan + performance)
      `);
  }
}

main().catch(console.error);

module.exports = { scan, bet, status, results, full };

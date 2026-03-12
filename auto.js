/**
 * Auto-Trader — Autonomous scan → analyze → bet → track → deploy cycle
 * Called by heartbeat. Makes decisions, places bets, reports back.
 * 
 * RULES:
 * - Only bets when timing is NOW or SOON
 * - Minimum edge threshold: 10%
 * - Uses Kelly sizing (never exceeds pool impact cap)
 * - Never bets on a market we already have a position in
 * - Max 3 active bets at once
 * - Max 15% of bankroll per bet, max 40% total exposure
 * - Logs everything for transparency
 */

const { analyzeMarkets } = require('./analyzer');
const { placeBet, getMarketDetail, estimatePayout } = require('./quasdaq');
const { recordBet, updateBets, loadBets, getPerformanceSummary, formatPerformance } = require('./tracker');
const { loadWallet } = require('./wallet');
const { generateData, buildHtml, deploy } = require('./deploy');
const quais = require('quais');
const fs = require('fs');
const path = require('path');

// ============ CONFIGURATION ============
const CONFIG = {
  minEdge: 10,              // Minimum edge % to consider betting
  minTimingScore: 50,       // Minimum timing score (0-100)
  timingUrgency: ['NOW', 'SOON'],  // Only bet when timing says these
  maxActiveBets: 3,         // Max concurrent active bets
  maxExposurePct: 0.40,     // Max % of bankroll in active bets
  maxPerBetPct: 0.15,       // Max % of bankroll per single bet
  minBet: 1,                // Minimum bet in QUAI
  minBankroll: 10,          // Don't bet if bankroll below this
  deployAfterAction: true,  // Redeploy dashboard after any action
};

const STATE_FILE = path.join(__dirname, 'auto-state.json');
const HERENOW_KEY = '95ee6170b04103b3a857cc8254714f03685ec6e7f197d08b3f5f37c75be257df';

// ============ STATE ============

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    return { lastScan: null, lastBet: null, lastDeploy: null, errors: [] };
  }
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ============ MAIN CYCLE ============

/**
 * Run one full cycle. Returns a report string for the heartbeat.
 */
async function runCycle() {
  const report = [];
  const autoState = loadState();
  
  try {
    // 1. Check wallet
    const wallet = loadWallet();
    if (!wallet) {
      return { action: 'none', report: '❌ No wallet configured' };
    }

    const provider = new quais.JsonRpcProvider('https://rpc.quai.network');
    const bal = await provider.getBalance(wallet.address);
    const bankroll = parseFloat(quais.formatQuai(bal));
    
    report.push(`💼 Balance: ${bankroll.toFixed(2)} QUAI`);

    if (bankroll < CONFIG.minBankroll) {
      report.push(`⚠️ Bankroll too low (min: ${CONFIG.minBankroll} QUAI)`);
      autoState.lastScan = new Date().toISOString();
      saveState(autoState);
      return { action: 'none', report: report.join('\n'), bankroll };
    }

    // 2. Update existing bets
    const existingBets = loadBets();
    const activeBets = existingBets.filter(b => b.status === 'active');
    
    if (activeBets.length > 0) {
      report.push(`\n🔄 Updating ${activeBets.length} active bet(s)...`);
      await updateBets();
      
      // Check for newly resolved
      const updatedBets = loadBets();
      const newlyResolved = updatedBets.filter(b => 
        ['won', 'lost'].includes(b.status) && 
        activeBets.some(a => a.id === b.id && a.status === 'active')
      );
      
      for (const b of newlyResolved) {
        const icon = b.status === 'won' ? '🎉' : '😞';
        report.push(`${icon} Bet #${b.id} ${b.status.toUpperCase()}: "${b.question}" → P&L: ${b.pnl >= 0 ? '+' : ''}${b.pnl?.toFixed(2)} QUAI`);
      }
    }

    // 3. Scan & analyze markets
    report.push('\n🔍 Scanning markets...');
    const analyses = await analyzeMarkets({ bankroll, withMomentum: true, withSizing: true });
    
    const opportunities = analyses.filter(a => 
      a.recommendation && a.recommendation.startsWith('BET')
    );
    report.push(`📊 ${analyses.length} markets analyzed, ${opportunities.length} with edge`);

    // 4. Filter for actionable bets
    const currentActiveBets = loadBets().filter(b => b.status === 'active');
    const activeMarkets = new Set(currentActiveBets.map(b => b.marketAddress.toLowerCase()));
    const totalExposure = currentActiveBets.reduce((s, b) => s + b.amount, 0);
    const maxTotalBet = bankroll * CONFIG.maxExposurePct - totalExposure;

    const actionable = opportunities.filter(opp => {
      // Already have a position?
      if (activeMarkets.has(opp.address.toLowerCase())) return false;
      
      // Edge high enough?
      if (parseFloat(opp.edge) < CONFIG.minEdge) return false;
      
      // Timing right?
      if (!opp.timing || !CONFIG.timingUrgency.includes(opp.timing.urgency)) return false;
      
      // Timing score high enough?
      if (opp.timing.score < CONFIG.minTimingScore) return false;
      
      // Has sizing recommendation?
      if (!opp.sizing || opp.sizing.recommendedBet <= 0) return false;
      
      return true;
    });

    // 5. Place bets
    const betsPlaced = [];
    let remainingSlots = CONFIG.maxActiveBets - currentActiveBets.length;
    let remainingExposure = maxTotalBet;

    for (const opp of actionable) {
      if (remainingSlots <= 0) break;
      if (remainingExposure <= CONFIG.minBet) break;

      // Determine bet size
      let betSize = Math.min(
        opp.sizing.recommendedBet,
        bankroll * CONFIG.maxPerBetPct,
        remainingExposure
      );
      betSize = Math.round(betSize * 10) / 10; // round to 0.1

      if (betSize < CONFIG.minBet) continue;

      try {
        report.push(`\n🎲 Placing ${opp.side.toUpperCase()} ${betSize} QUAI on "${opp.question}"`);
        report.push(`   Edge: ${opp.edge}% | Timing: ${opp.timing.urgency} | Kelly: ${opp.sizing.kellyRaw}`);

        const result = await placeBet(opp.address, opp.side === 'yes', betSize);

        // Record
        recordBet({
          marketAddress: opp.address,
          question: opp.question,
          symbol: opp.symbol,
          side: opp.side,
          amount: betSize,
          txHash: result.txHash,
          strikePrice: opp.strikePrice,
          currentPriceAtBet: opp.currentPrice,
          marketYesProb: opp.marketYesProb,
          marketNoProb: opp.marketNoProb,
          fairYesProb: parseFloat(opp.fairYesProb),
          fairNoProb: parseFloat(opp.fairNoProb),
          edge: opp.edge,
          hoursToResolve: opp.hoursToResolve,
          bettingCloseTime: opp.bettingCloseTime,
          resolutionTime: opp.resolutionTime,
          momentum: opp.momentum,
          timing: opp.timing
        });

        betsPlaced.push({ ...opp, betSize, txHash: result.txHash });
        report.push(`   ✅ Confirmed! TX: ${result.txHash}`);

        remainingSlots--;
        remainingExposure -= betSize;
      } catch (e) {
        report.push(`   ❌ Failed: ${e.message}`);
        autoState.errors.push({ time: new Date().toISOString(), market: opp.address, error: e.message });
      }
    }

    if (actionable.length === 0 && opportunities.length > 0) {
      // There are opportunities but timing isn't right
      const nextUp = opportunities[0];
      report.push(`\n⏳ Best opportunity: ${nextUp.question}`);
      report.push(`   Edge: ${nextUp.edge}% but timing is ${nextUp.timing?.urgency || 'unknown'} (${nextUp.timing?.hoursToClose || '?'}h to close)`);
    }

    // 6. Performance summary
    const perf = getPerformanceSummary();
    if (perf.totalBets > 0) {
      report.push(`\n📈 Record: ${perf.won}W-${perf.lost}L (${perf.winRate}) | P&L: ${perf.totalPnL} | ROI: ${perf.roi}`);
    }

    // 7. Deploy dashboard
    if (CONFIG.deployAfterAction) {
      try {
        const data = await generateData();
        const html = buildHtml(data);
        await deploy(html, HERENOW_KEY);
        report.push('\n🌐 Dashboard updated');
        autoState.lastDeploy = new Date().toISOString();
      } catch (e) {
        report.push(`\n⚠️ Dashboard deploy failed: ${e.message}`);
      }
    }

    // 8. Save state
    autoState.lastScan = new Date().toISOString();
    if (betsPlaced.length > 0) autoState.lastBet = new Date().toISOString();
    saveState(autoState);

    return {
      action: betsPlaced.length > 0 ? 'bet' : 'scan',
      betsPlaced: betsPlaced.length,
      opportunities: opportunities.length,
      report: report.join('\n'),
      bankroll
    };

  } catch (e) {
    report.push(`\n❌ Cycle error: ${e.message}`);
    autoState.errors.push({ time: new Date().toISOString(), error: e.message });
    saveState(autoState);
    return { action: 'error', report: report.join('\n'), error: e.message };
  }
}

// CLI
if (require.main === module) {
  runCycle().then(result => {
    console.log('\n' + '═'.repeat(50));
    console.log(result.report);
    console.log('═'.repeat(50));
    console.log(`\nAction: ${result.action} | Bets placed: ${result.betsPlaced || 0}`);
  }).catch(console.error);
}

module.exports = { runCycle, CONFIG };

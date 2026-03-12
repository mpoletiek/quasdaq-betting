/**
 * Bet Tracker & Results Logger
 * Tracks all bets placed, monitors outcomes, records P&L
 */

const fs = require('fs');
const path = require('path');
const quais = require('quais');
const { getMarketDetail } = require('./quasdaq');
const { loadWallet } = require('./wallet');
const { getCurrentPrice, parseQuestionForAsset } = require('./prices');

const BETS_FILE = path.join(__dirname, 'bets.json');
const RESULTS_FILE = path.join(__dirname, 'results.json');

// ============ BET LOGGING ============

function loadBets() {
  if (!fs.existsSync(BETS_FILE)) return [];
  return JSON.parse(fs.readFileSync(BETS_FILE, 'utf-8'));
}

function saveBets(bets) {
  fs.writeFileSync(BETS_FILE, JSON.stringify(bets, null, 2));
}

function loadResults() {
  if (!fs.existsSync(RESULTS_FILE)) return [];
  return JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf-8'));
}

function saveResults(results) {
  fs.writeFileSync(RESULTS_FILE, JSON.stringify(results, null, 2));
}

/**
 * Record a new bet
 */
function recordBet({ marketAddress, question, symbol, side, amount, txHash, 
                     strikePrice, currentPriceAtBet, marketYesProb, marketNoProb,
                     fairYesProb, fairNoProb, edge, hoursToResolve,
                     bettingCloseTime, resolutionTime }) {
  const bets = loadBets();
  
  const bet = {
    id: bets.length + 1,
    marketAddress: marketAddress.toLowerCase(),
    question,
    symbol: symbol || null,
    side, // 'yes' or 'no'
    amount: parseFloat(amount),
    txHash,
    strikePrice,
    currentPriceAtBet,
    marketYesProb,
    marketNoProb,
    fairYesProb,
    fairNoProb,
    edge,
    hoursToResolve,
    bettingCloseTime,
    resolutionTime,
    placedAt: new Date().toISOString(),
    status: 'active', // active | won | lost | cancelled | claimed
    payout: null,
    resolvedPrice: null,
    resolvedAt: null,
    claimTxHash: null,
    pnl: null
  };

  bets.push(bet);
  saveBets(bets);
  
  console.log(`\n📝 Bet #${bet.id} recorded:`);
  console.log(`   ${side.toUpperCase()} ${amount} QUAI on "${question}"`);
  console.log(`   Edge: ${edge}% | Strike: $${strikePrice} | Price at bet: $${currentPriceAtBet}`);
  
  return bet;
}

/**
 * Check and update all active bets
 */
async function updateBets() {
  const bets = loadBets();
  const activeBets = bets.filter(b => b.status === 'active');
  
  if (activeBets.length === 0) {
    console.log('No active bets to update.');
    return bets;
  }

  const walletData = loadWallet();
  const provider = new quais.JsonRpcProvider('https://rpc.quai.network');
  
  console.log(`\n🔄 Updating ${activeBets.length} active bet(s)...\n`);

  for (const bet of activeBets) {
    try {
      const detail = await getMarketDetail(bet.marketAddress);
      
      // Market resolved
      if (detail.status === 1) {
        const won = (bet.side === 'yes' && detail.yesWon) || 
                    (bet.side === 'no' && !detail.yesWon);
        
        bet.status = won ? 'won' : 'lost';
        bet.resolvedPrice = detail.resolvedPrice;
        bet.resolvedAt = new Date().toISOString();

        if (won && walletData) {
          // Calculate payout - use actual pool data for accuracy
          // In parimutuel: winner gets (their_bet * total_pool_with_fees / winning_pool)
          try {
            // Convert BigInts to numbers
            const yesPool = parseFloat(String(detail.yesPool || 0));
            const noPool = parseFloat(String(detail.noPool || 0));
            const totalPool = yesPool + noPool;
            
            console.log(`  Pool data: yes=${yesPool}, no=${noPool}, total=${totalPool}`);
            
            // Only calculate if we have pool data
            if (totalPool > 0) {
              const treasuryFee = totalPool * 0.02; // 2% treasury
              const creatorFee = totalPool * 0.01;  // 1% creator
              const netPool = totalPool - treasuryFee - creatorFee;
              
              if (bet.side === 'yes' && yesPool > 0) {
                bet.payout = (bet.amount * netPool / yesPool);
              } else if (bet.side === 'no' && noPool > 0) {
                bet.payout = (bet.amount * netPool / noPool);
              } else {
                bet.payout = 0;
              }
            } else {
              // Fallback: use estimate if pool data not available
              bet.payout = bet.amount * 2; // Assume 2x return as fallback
            }
            bet.pnl = bet.payout - bet.amount;
          } catch (e) {
            console.log(`  Payout calculation error: ${e.message}`);
            // Fallback
            bet.payout = bet.amount * 2;
            bet.pnl = bet.amount;
          }
        } else {
          bet.payout = 0;
          bet.pnl = -bet.amount;
        }

        const icon = won ? '🎉' : '😞';
        console.log(`  ${icon} Bet #${bet.id}: ${bet.status.toUpperCase()}`);
        console.log(`     "${bet.question}"`);
        console.log(`     Resolved price: $${bet.resolvedPrice} (strike: $${bet.strikePrice})`);
        console.log(`     P&L: ${bet.pnl >= 0 ? '+' : ''}${bet.pnl?.toFixed(2)} QUAI`);
      }
      // Market cancelled
      else if (detail.status === 2) {
        bet.status = 'cancelled';
        bet.pnl = 0;
        console.log(`  ⚠️  Bet #${bet.id}: CANCELLED — "${bet.question}"`);
      }
      // Still active — show current state
      else {
        const symbol = parseQuestionForAsset(bet.question);
        const priceData = symbol ? await getCurrentPrice(symbol) : null;
        const currentPrice = priceData?.price;
        
        console.log(`  ⏳ Bet #${bet.id}: ACTIVE`);
        console.log(`     "${bet.question}"`);
        console.log(`     ${bet.side.toUpperCase()} ${bet.amount} QUAI`);
        if (currentPrice) {
          const vs = currentPrice > bet.strikePrice ? '📈 ABOVE' : '📉 BELOW';
          console.log(`     Current: $${currentPrice.toLocaleString()} ${vs} strike $${bet.strikePrice}`);
        }
        console.log(`     Resolves: ${bet.resolutionTime}`);
      }
    } catch (e) {
      console.error(`  ❌ Error updating bet #${bet.id}: ${e.message}`);
    }
  }

  saveBets(bets);
  
  // Archive results for resolved bets
  archiveResults(bets);
  
  return bets;
}

/**
 * Archive resolved bets to results file for historical tracking
 */
function archiveResults(bets) {
  const results = loadResults();
  const existingIds = new Set(results.map(r => r.id));
  
  const newResults = bets
    .filter(b => ['won', 'lost', 'cancelled'].includes(b.status))
    .filter(b => !existingIds.has(b.id));
  
  if (newResults.length > 0) {
    results.push(...newResults);
    saveResults(results);
    console.log(`\n📊 Archived ${newResults.length} new result(s)`);
  }
}

/**
 * Get performance summary
 */
function getPerformanceSummary() {
  const bets = loadBets();
  
  if (bets.length === 0) {
    return { totalBets: 0, message: 'No bets placed yet.' };
  }

  const resolved = bets.filter(b => ['won', 'lost'].includes(b.status));
  const active = bets.filter(b => b.status === 'active');
  const won = bets.filter(b => b.status === 'won');
  const lost = bets.filter(b => b.status === 'lost');
  const claimed = bets.filter(b => b.status === 'claimed');
  
  const totalWagered = bets.reduce((s, b) => s + b.amount, 0);
  const totalPnL = resolved.reduce((s, b) => s + (b.pnl || 0), 0);
  const totalClaimed = claimed.reduce((s, b) => s + (b.payout || 0), 0);
  const winRate = resolved.length > 0 ? (won.length / resolved.length * 100) : 0;
  const avgEdge = bets.reduce((s, b) => s + parseFloat(b.edge || 0), 0) / bets.length;
  const biggestWin = Math.max(0, ...won.map(b => b.pnl || 0));
  const biggestLoss = Math.min(0, ...lost.map(b => b.pnl || 0));

  const summary = {
    totalBets: bets.length,
    activeBets: active.length,
    resolved: resolved.length,
    won: won.length,
    lost: lost.length,
    cancelled: bets.filter(b => b.status === 'cancelled').length,
    winRate: winRate.toFixed(1) + '%',
    totalWagered: totalWagered.toFixed(2) + ' QUAI',
    totalPnL: (totalPnL >= 0 ? '+' : '') + totalPnL.toFixed(2) + ' QUAI',
    totalClaimed: totalClaimed.toFixed(2) + ' QUAI',
    avgEdgeAtEntry: avgEdge.toFixed(1) + '%',
    biggestWin: biggestWin.toFixed(2) + ' QUAI',
    biggestLoss: biggestLoss.toFixed(2) + ' QUAI',
    roi: totalWagered > 0 ? ((totalPnL / totalWagered) * 100).toFixed(1) + '%' : 'N/A'
  };

  return summary;
}

/**
 * Format performance summary for display
 */
function formatPerformance() {
  const s = getPerformanceSummary();
  
  if (s.totalBets === 0) return '📊 No bets placed yet.\n';

  let output = '\n📊 BETTING PERFORMANCE\n';
  output += '═'.repeat(40) + '\n\n';
  output += `  Total Bets:     ${s.totalBets} (${s.activeBets} active)\n`;
  output += `  Record:         ${s.won}W - ${s.lost}L (${s.winRate})\n`;
  output += `  Total Wagered:  ${s.totalWagered}\n`;
  output += `  Total P&L:      ${s.totalPnL}\n`;
  output += `  ROI:            ${s.roi}\n`;
  output += `  Avg Edge:       ${s.avgEdgeAtEntry}\n`;
  output += `  Biggest Win:    ${s.biggestWin}\n`;
  output += `  Biggest Loss:   ${s.biggestLoss}\n`;
  
  return output;
}

/**
 * List all bets with their current status
 */
function listBets(filter) {
  const bets = loadBets();
  let filtered = bets;
  
  if (filter === 'active') filtered = bets.filter(b => b.status === 'active');
  else if (filter === 'resolved') filtered = bets.filter(b => ['won', 'lost'].includes(b.status));
  
  if (filtered.length === 0) {
    console.log(`No ${filter || ''} bets found.`);
    return;
  }

  console.log(`\n📋 Bets (${filter || 'all'}):\n`);
  for (const b of filtered) {
    const icon = { active: '⏳', won: '🎉', lost: '😞', cancelled: '⚠️', claimed: '💰' }[b.status] || '❓';
    console.log(`  ${icon} #${b.id} — ${b.side.toUpperCase()} ${b.amount} QUAI`);
    console.log(`     "${b.question}"`);
    console.log(`     Status: ${b.status} | Edge: ${b.edge}% | Placed: ${b.placedAt}`);
    if (b.pnl !== null) console.log(`     P&L: ${b.pnl >= 0 ? '+' : ''}${b.pnl.toFixed(2)} QUAI`);
    console.log();
  }
}

// CLI
if (require.main === module) {
  const cmd = process.argv[2];
  
  switch (cmd) {
    case 'update':
      updateBets().catch(console.error);
      break;
    case 'list':
      listBets(process.argv[3]);
      break;
    case 'performance':
    case 'perf':
      console.log(formatPerformance());
      break;
    default:
      console.log(`
Bet Tracker CLI

Usage: node tracker.js <command>

Commands:
  update              Check & update all active bets
  list [active|resolved]  List bets
  performance         Show P&L summary
      `);
  }
}

module.exports = { 
  recordBet, updateBets, getPerformanceSummary, formatPerformance, listBets,
  loadBets, saveBets 
};

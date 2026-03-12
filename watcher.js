/**
 * Lightweight Market Watcher
 * Runs every 5 minutes via cron. Only checks if any markets are closing soon.
 * If it finds one with a short window, outputs an alert for the main session to pick up.
 * 
 * Cheap: no momentum, no price history, no dashboard deploy.
 * Just: fetch markets → check close times → alert if urgent.
 */

const { listMarkets } = require('./quasdaq');
const { getCurrentPrice, parseQuestionForAsset, parseQuestionForStrike } = require('./prices');
const { loadBets } = require('./tracker');
const { loadWallet } = require('./wallet');
const quais = require('quais');

const ALERT_THRESHOLD_MINUTES = 30; // Alert if betting closes within this window
const MIN_EDGE_QUICK = 8;           // Lower threshold for quick-close markets

async function watch() {
  try {
    const markets = await listMarkets();
    const now = Date.now();
    
    // Find markets closing soon
    const closingSoon = markets
      .filter(m => m.status === 'Open')
      .map(m => {
        const closeTime = new Date(m.bettingCloseTime).getTime();
        const minutesToClose = (closeTime - now) / (1000 * 60);
        return { ...m, minutesToClose };
      })
      .filter(m => m.minutesToClose > 0 && m.minutesToClose <= ALERT_THRESHOLD_MINUTES);

    if (closingSoon.length === 0) {
      // Nothing urgent
      console.log('WATCHER_OK');
      return;
    }

    // Check if we already have positions in these markets
    const bets = loadBets();
    const activeMarkets = new Set(bets.filter(b => b.status === 'active').map(b => b.marketAddress.toLowerCase()));

    // Quick edge check on closing markets
    const alerts = [];
    for (const market of closingSoon) {
      if (activeMarkets.has(market.address.toLowerCase())) continue;

      const symbol = parseQuestionForAsset(market.question);
      const strike = parseQuestionForStrike(market.question);
      if (!symbol || !strike) continue;

      const priceData = await getCurrentPrice(symbol);
      if (!priceData || !priceData.price) continue;

      const currentPrice = priceData.price;
      const yesProb = market.yesPool / (market.yesPool + market.noPool) * 100;
      const noProb = 100 - yesProb;

      // Quick fair estimate (simplified — no momentum)
      const aboveStrike = currentPrice > strike;
      const distance = Math.abs((currentPrice - strike) / strike * 100);
      
      // For very short timeframes, current position is highly predictive
      let fairYes;
      if (distance > 5) fairYes = aboveStrike ? 90 : 10;
      else if (distance > 2) fairYes = aboveStrike ? 80 : 20;
      else if (distance > 0.5) fairYes = aboveStrike ? 65 : 35;
      else fairYes = 50;

      const yesEdge = fairYes - yesProb;
      const noEdge = (100 - fairYes) - noProb;
      const bestEdge = Math.max(yesEdge, noEdge);
      const side = yesEdge >= noEdge ? 'YES' : 'NO';

      if (bestEdge >= MIN_EDGE_QUICK) {
        alerts.push({
          address: market.address,
          question: market.question,
          symbol,
          currentPrice,
          strike,
          minutesToClose: Math.round(market.minutesToClose),
          side,
          edge: bestEdge.toFixed(1),
          marketOdds: `YES ${yesProb.toFixed(0)}% / NO ${noProb.toFixed(0)}%`,
          volume: market.totalVolume
        });
      }
    }

    if (alerts.length === 0) {
      console.log('WATCHER_OK');
      return;
    }

    // Output alert — this gets picked up by the cron handler
    console.log('WATCHER_ALERT');
    for (const a of alerts) {
      console.log(`🚨 URGENT: ${a.question}`);
      console.log(`   ${a.symbol}: $${a.currentPrice.toLocaleString()} vs $${a.strike.toLocaleString()}`);
      console.log(`   ${a.side} edge: ${a.edge}% | ${a.marketOdds} | Vol: ${a.volume.toFixed(0)} QUAI`);
      console.log(`   ⏰ Betting closes in ${a.minutesToClose} minutes!`);
      console.log(`   📍 ${a.address}`);
    }
  } catch (e) {
    console.error('WATCHER_ERROR:', e.message);
  }
}

watch();

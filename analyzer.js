/**
 * Market Analyzer v2
 * Discovers open markets, calculates edge with momentum + timing + sizing
 */

const { listMarkets, getMarketDetail, estimatePayout } = require('./quasdaq');
const { getCurrentPrice, parseQuestionForAsset, parseQuestionForStrike, fetchCryptoPrices, COINGECKO_IDS } = require('./prices');
const { fetchPriceHistory, analyzeMomentum } = require('./momentum');
const { calculateBetSize } = require('./sizing');
const { loadWallet } = require('./wallet');
const quais = require('quais');

/**
 * Analyze all open markets for edge opportunities
 * @param {Object} opts
 * @param {number} [opts.bankroll] - Override bankroll (auto-fetches if omitted)
 * @param {boolean} [opts.withMomentum=true] - Include momentum analysis
 * @param {boolean} [opts.withSizing=true] - Include bet sizing
 */
async function analyzeMarkets(opts = {}) {
  const { withMomentum = true, withSizing = true } = opts;
  
  console.log('🔍 Fetching open markets...\n');
  const markets = await listMarkets();
  const openMarkets = markets.filter(m => m.status === 'Open');
  
  if (openMarkets.length === 0) {
    console.log('No open markets found.');
    return [];
  }

  console.log(`Found ${openMarkets.length} open markets. Analyzing...\n`);

  // Pre-fetch all crypto prices in one batch
  const allSymbols = openMarkets.map(m => parseQuestionForAsset(m.question)).filter(Boolean);
  const cryptoSymbols = [...new Set(allSymbols.filter(s => COINGECKO_IDS[s]))];
  if (cryptoSymbols.length > 0) {
    await fetchCryptoPrices(cryptoSymbols);
  }

  // Get bankroll for sizing
  let bankroll = opts.bankroll || 0;
  if (withSizing && !bankroll) {
    try {
      const wallet = loadWallet();
      if (wallet) {
        const provider = new quais.JsonRpcProvider('https://rpc.quai.network');
        const bal = await provider.getBalance(wallet.address);
        bankroll = parseFloat(quais.formatQuai(bal));
      }
    } catch (e) { /* no wallet or can't connect */ }
  }

  const analyses = [];

  for (const market of openMarkets) {
    try {
      const analysis = await analyzeMarket(market, { withMomentum, withSizing, bankroll });
      if (analysis) analyses.push(analysis);
    } catch (e) {
      console.error(`  ⚠️  Error analyzing ${market.address}: ${e.message}`);
    }
  }

  // Sort by adjusted edge (best opportunities first)
  analyses.sort((a, b) => Math.abs(b.adjustedEdge || b.edge) - Math.abs(a.adjustedEdge || a.edge));

  return analyses;
}

/**
 * Analyze a single market with full pipeline
 */
async function analyzeMarket(market, opts = {}) {
  const { withMomentum = true, withSizing = true, bankroll = 0 } = opts;
  
  const symbol = parseQuestionForAsset(market.question);
  const strikeFromQ = parseQuestionForStrike(market.question);

  if (!symbol) {
    return makeSkip(market, null, strikeFromQ, 'Cannot identify asset from question');
  }

  const priceData = await getCurrentPrice(symbol);
  if (!priceData || !priceData.price) {
    return makeSkip(market, symbol, strikeFromQ, `Could not fetch price for ${symbol}`);
  }

  const currentPrice = priceData.price;
  const strike = strikeFromQ;
  if (!strike) {
    return makeSkip(market, symbol, strikeFromQ, 'Cannot parse strike price');
  }

  // ============ BASE PROBABILITY (log-normal model) ============
  const distancePercent = ((currentPrice - strike) / strike) * 100;
  const resolveTime = new Date(market.resolutionTime).getTime();
  const closeTime = new Date(market.bettingCloseTime).getTime();
  const now = Date.now();
  const hoursToResolve = Math.max(0, (resolveTime - now) / (1000 * 60 * 60));
  const hoursToClose = Math.max(0, (closeTime - now) / (1000 * 60 * 60));
  
  let fairYesProb = estimateFairProbability(currentPrice, strike, hoursToResolve);

  // ============ MOMENTUM ADJUSTMENT ============
  let momentum = null;
  if (withMomentum) {
    try {
      const history = await fetchPriceHistory(symbol, Math.min(24, hoursToResolve * 2));
      if (history && history.length >= 5) {
        momentum = analyzeMomentum(history, currentPrice, strike, hoursToResolve);
        // Apply momentum adjustment to fair probability
        fairYesProb = Math.max(2, Math.min(98, fairYesProb + momentum.adjustment));
      }
    } catch (e) {
      // Momentum is optional — continue without
    }
  }

  const fairNoProb = 100 - fairYesProb;
  const marketYesProb = parseFloat(market.yesProb);
  const marketNoProb = parseFloat(market.noProb);

  // ============ EDGE CALCULATION ============
  const yesEdge = fairYesProb - marketYesProb;
  const noEdge = fairNoProb - marketNoProb;

  let recommendation, edge, side;
  if (yesEdge >= noEdge && yesEdge > 5) {
    recommendation = 'BET YES';
    edge = yesEdge;
    side = 'yes';
  } else if (noEdge > yesEdge && noEdge > 5) {
    recommendation = 'BET NO';
    edge = noEdge;
    side = 'no';
  } else {
    recommendation = 'PASS';
    edge = Math.max(yesEdge, noEdge);
    side = null;
  }

  // ============ TIMING ============
  const timing = analyzeTiming(hoursToClose, hoursToResolve, edge);

  // ============ BET SIZING ============
  let sizing = null;
  if (withSizing && side && bankroll > 0) {
    sizing = calculateBetSize({
      bankroll,
      fairProb: (side === 'yes' ? fairYesProb : fairNoProb) / 100,
      marketProb: (side === 'yes' ? marketYesProb : marketNoProb) / 100,
      yesPool: market.yesPool,
      noPool: market.noPool,
      betYes: side === 'yes',
      edge: Math.abs(edge)
    });
  }

  return {
    address: market.address,
    question: market.question,
    symbol,
    currentPrice,
    strikePrice: strike,
    distancePercent: distancePercent.toFixed(2) + '%',
    priceVsStrike: currentPrice > strike ? 'ABOVE' : currentPrice < strike ? 'BELOW' : 'AT',
    hoursToResolve: hoursToResolve.toFixed(1),
    hoursToClose: hoursToClose.toFixed(1),
    marketYesProb,
    marketNoProb,
    fairYesProb: fairYesProb.toFixed(1),
    fairNoProb: fairNoProb.toFixed(1),
    yesEdge: yesEdge.toFixed(1),
    noEdge: noEdge.toFixed(1),
    edge: Math.abs(edge).toFixed(1),
    adjustedEdge: Math.abs(edge).toFixed(1),
    side,
    recommendation,
    momentum: momentum ? {
      direction: momentum.direction,
      shortTermReturn: momentum.shortTermReturn + '%',
      projectedPrice: momentum.projectedPrice,
      projectedAboveStrike: momentum.projectedAboveStrike,
      adjustment: momentum.adjustment,
      reason: momentum.reason
    } : null,
    timing,
    sizing: sizing ? {
      recommendedBet: sizing.recommendedBet,
      expectedValue: sizing.expectedValue,
      effectiveMultiplier: sizing.effectiveMultiplier,
      kellyRaw: sizing.kellyRaw + '%',
      poolImpactCap: sizing.poolImpactCap,
      reason: sizing.reason
    } : null,
    volume: market.totalVolume,
    yesPool: market.yesPool,
    noPool: market.noPool,
    bettingCloseTime: market.bettingCloseTime,
    resolutionTime: market.resolutionTime,
    change24h: priceData.change24h ? priceData.change24h.toFixed(2) + '%' : null
  };
}

// ============ TIMING ANALYSIS ============

/**
 * Analyze timing — is now a good time to bet, or should we wait?
 * 
 * Key insight: in parimutuel pools, betting later is often better because:
 * 1. You see the final odds more clearly
 * 2. Less time for the pool to shift against you
 * 3. You can react to price movements closer to resolution
 * 
 * But betting too late risks missing the window entirely.
 */
function analyzeTiming(hoursToClose, hoursToResolve, edge) {
  // How urgent is this bet?
  let urgency, advice;

  if (hoursToClose <= 0) {
    return { urgency: 'CLOSED', advice: 'Betting window has closed', score: 0 };
  }

  if (hoursToClose < 0.5) {
    urgency = 'NOW';
    advice = 'Betting closes in <30min — bet now or miss it';
  } else if (hoursToClose < 2) {
    urgency = 'SOON';
    advice = `${hoursToClose.toFixed(1)}h until close — good time to enter if edge is solid`;
  } else if (hoursToClose < 6) {
    urgency = 'WATCH';
    advice = `${hoursToClose.toFixed(1)}h until close — can wait for better entry, but don't forget`;
  } else if (hoursToClose < 24) {
    urgency = 'PATIENT';
    advice = `${hoursToClose.toFixed(1)}h until close — consider waiting for odds to settle`;
  } else {
    urgency = 'WAIT';
    advice = `${hoursToClose.toFixed(1)}h until close — early entry, odds will likely shift`;
  }

  // Timing score: higher = better time to bet now
  // Favors: close to deadline + high edge + short resolution
  let score = 0;
  
  // Closer to close = higher urgency score
  if (hoursToClose < 1) score += 40;
  else if (hoursToClose < 4) score += 30;
  else if (hoursToClose < 12) score += 20;
  else score += 10;

  // Higher edge = more confident to enter now
  const absEdge = Math.abs(edge);
  if (absEdge > 20) score += 30;
  else if (absEdge > 10) score += 20;
  else score += 10;

  // Short resolution = price less likely to drift much more
  if (hoursToResolve < 6) score += 20;
  else if (hoursToResolve < 24) score += 15;
  else score += 5;

  // Override: if edge is huge (>25%) and close is <6h, always go now
  if (absEdge > 25 && hoursToClose < 6) {
    urgency = 'NOW';
    advice = `Strong edge (${absEdge.toFixed(0)}%) with ${hoursToClose.toFixed(1)}h to close — take it`;
    score = 90;
  }

  return {
    urgency,
    advice,
    score: Math.min(100, score),
    hoursToClose: hoursToClose.toFixed(1),
    hoursToResolve: hoursToResolve.toFixed(1)
  };
}

// ============ HELPERS ============

function makeSkip(market, symbol, strike, reason) {
  return {
    address: market.address,
    question: market.question,
    symbol, currentPrice: null, strikePrice: strike,
    marketYesProb: parseFloat(market.yesProb),
    marketNoProb: parseFloat(market.noProb),
    edge: 0, adjustedEdge: 0, recommendation: 'SKIP', reason,
    volume: market.totalVolume,
    bettingCloseTime: market.bettingCloseTime,
    resolutionTime: market.resolutionTime
  };
}

function estimateFairProbability(currentPrice, strikePrice, hoursToResolve) {
  const dailyVol = 0.03;
  const daysToResolve = Math.max(hoursToResolve / 24, 0.01);
  const scaledVol = dailyVol * Math.sqrt(daysToResolve);
  const logReturn = Math.log(currentPrice / strikePrice);
  const zScore = logReturn / (scaledVol || 0.01);
  const probability = normalCDF(zScore) * 100;
  return Math.max(2, Math.min(98, probability));
}

function normalCDF(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741;
  const a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);
  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * y);
}

// ============ DISPLAY ============

function formatAnalysis(analyses) {
  let output = '📊 QUASDAQ MARKET ANALYSIS\n';
  output += '═'.repeat(55) + '\n\n';

  const actionable = analyses.filter(a => a.recommendation !== 'SKIP');
  const bets = actionable.filter(a => a.recommendation.startsWith('BET'));
  const passes = actionable.filter(a => a.recommendation === 'PASS');

  if (bets.length > 0) {
    output += '🎯 OPPORTUNITIES WITH EDGE:\n\n';
    for (const a of bets) {
      output += `  ${a.recommendation} — ${a.question}\n`;
      output += `  📍 ${a.address}\n`;
      output += `  💰 ${a.symbol}: $${a.currentPrice.toLocaleString()} (${a.priceVsStrike} strike $${a.strikePrice.toLocaleString()}, ${a.distancePercent})\n`;
      output += `  📈 Market: YES ${a.marketYesProb}% / NO ${a.marketNoProb}%\n`;
      output += `  🧠 Fair:   YES ${a.fairYesProb}% / NO ${a.fairNoProb}%\n`;
      output += `  ⚡ Edge: ${a.edge}%\n`;
      
      // Momentum
      if (a.momentum) {
        const m = a.momentum;
        const arrow = m.adjustment > 0 ? '↑' : m.adjustment < 0 ? '↓' : '→';
        output += `  📉 Momentum: ${m.direction} (${m.shortTermReturn} recent) ${arrow} adj: ${m.adjustment > 0 ? '+' : ''}${m.adjustment}pts\n`;
        output += `     Projected: $${m.projectedPrice.toLocaleString()} (${m.projectedAboveStrike ? 'above' : 'below'} strike)\n`;
      }

      // Timing
      if (a.timing) {
        const t = a.timing;
        const timerIcon = { NOW: '🔴', SOON: '🟡', WATCH: '🟢', PATIENT: '⏳', WAIT: '💤' }[t.urgency] || '⏰';
        output += `  ${timerIcon} Timing: ${t.urgency} — ${t.advice}\n`;
      }

      // Sizing
      if (a.sizing) {
        const s = a.sizing;
        output += `  💵 Size: ${s.recommendedBet} QUAI (EV: ${s.expectedValue > 0 ? '+' : ''}${s.expectedValue} QUAI, ${s.effectiveMultiplier}x)\n`;
        output += `     Kelly: ${s.kellyRaw} | Pool impact cap: ${s.poolImpactCap} QUAI | ${s.reason}\n`;
      }

      output += `  📊 Volume: ${a.volume.toFixed(1)} QUAI (YES: ${a.yesPool.toFixed(1)} / NO: ${a.noPool.toFixed(1)})\n`;
      if (a.change24h) output += `  📉 24h change: ${a.change24h}\n`;
      output += '\n';
    }
  }

  if (passes.length > 0) {
    output += '⏸️  NO CLEAR EDGE:\n\n';
    for (const a of passes) {
      output += `  ${a.question}\n`;
      output += `  ${a.symbol}: $${a.currentPrice?.toLocaleString() || '?'} vs $${a.strikePrice?.toLocaleString() || '?'} | `;
      output += `Market YES ${a.marketYesProb}% / Fair YES ${a.fairYesProb}% | Edge: ${a.edge}%\n`;
      if (a.momentum) output += `  Momentum: ${a.momentum.reason}\n`;
      output += '\n';
    }
  }

  const skipped = analyses.filter(a => a.recommendation === 'SKIP');
  if (skipped.length > 0) {
    output += `⚠️  ${skipped.length} market(s) skipped (unknown asset or no price data)\n`;
  }

  return output;
}

// CLI
if (require.main === module) {
  analyzeMarkets().then(analyses => {
    console.log(formatAnalysis(analyses));
  }).catch(console.error);
}

module.exports = { analyzeMarkets, analyzeMarket, formatAnalysis, estimateFairProbability, analyzeTiming };

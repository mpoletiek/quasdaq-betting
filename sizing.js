/**
 * Bet Sizing — Kelly Criterion + Pool Impact
 * 
 * Calculates optimal bet size accounting for:
 * 1. Kelly criterion based on edge magnitude
 * 2. Pool impact — how our bet shifts the odds against us  
 * 3. Bankroll fraction limits for risk management
 */

const quais = require('quais');

/**
 * Calculate optimal bet size
 * 
 * @param {Object} params
 * @param {number} params.bankroll - Total QUAI balance
 * @param {number} params.fairProb - Our estimated fair probability (0-1)
 * @param {number} params.marketProb - Market-implied probability (0-1)
 * @param {number} params.yesPool - Current YES pool in QUAI
 * @param {number} params.noPool - Current NO pool in QUAI
 * @param {boolean} params.betYes - Which side we're betting
 * @param {number} params.edge - Edge in percentage points (e.g. 15 = 15%)
 * @param {number} [params.maxFraction=0.15] - Max fraction of bankroll per bet
 * @param {number} [params.kellyFraction=0.25] - Kelly reduction (quarter-Kelly default)
 * @param {number} [params.minBet=1] - Minimum bet in QUAI
 * 
 * @returns {Object} Sizing recommendation
 */
function calculateBetSize(params) {
  const {
    bankroll,
    fairProb,
    marketProb,
    yesPool,
    noPool,
    betYes,
    edge,
    maxFraction = 0.15,
    kellyFraction = 0.25,
    minBet = 1
  } = params;

  if (bankroll <= 0) {
    return {
      recommendedBet: 0,
      reason: 'No bankroll',
      details: {}
    };
  }

  const totalPool = yesPool + noPool;
  const ourPool = betYes ? yesPool : noPool;
  const otherPool = betYes ? noPool : yesPool;

  // ============ KELLY CRITERION ============
  // Standard Kelly: f* = (bp - q) / b
  // where b = net odds (payout ratio - 1), p = fair win prob, q = 1-p
  
  // In parimutuel: if we bet X on YES, our payout = X * (yesPool + noPool*0.97) / yesPool
  // But our bet changes the pool! So we need effective odds after our bet.
  
  const p = fairProb;
  const q = 1 - p;

  // Gross payout multiplier at current odds (before our bet)
  const currentMultiplier = totalPool > 0 ? (totalPool * 0.97) / ourPool : 2;
  // Net odds (what we gain per unit bet, excluding our stake back)
  const b = currentMultiplier - 1;

  // Kelly fraction
  const kellyRaw = b > 0 ? (b * p - q) / b : 0;
  const kellyBet = Math.max(0, kellyRaw * kellyFraction * bankroll);

  // ============ POOL IMPACT ============
  // Simulate how different bet sizes affect our expected payout
  // Find the bet size where marginal return starts declining sharply

  const impactAnalysis = analyzePoolImpact(ourPool, otherPool, fairProb, bankroll);
  
  // ============ FINAL SIZING ============
  
  // Start with Kelly
  let recommended = kellyBet;

  // Cap at pool impact sweet spot (don't move odds too much)
  if (impactAnalysis.sweetSpot > 0) {
    recommended = Math.min(recommended, impactAnalysis.sweetSpot);
  }

  // Cap at max bankroll fraction
  const maxBet = bankroll * maxFraction;
  recommended = Math.min(recommended, maxBet);

  // Floor at minimum
  if (recommended > 0 && recommended < minBet) {
    recommended = recommended >= minBet * 0.5 ? minBet : 0; // only round up if close
  }

  // Round to 1 decimal
  recommended = Math.round(recommended * 10) / 10;

  // Calculate expected value
  const evMultiplier = totalPool > 0 
    ? ((ourPool + recommended + otherPool) * 0.97) / (ourPool + recommended)
    : 2;
  const ev = recommended * (p * evMultiplier - 1);

  return {
    recommendedBet: recommended,
    currency: 'QUAI',
    bankroll,
    kellyRaw: parseFloat((kellyRaw * 100).toFixed(1)),
    kellyBet: parseFloat(kellyBet.toFixed(1)),
    maxBet: parseFloat(maxBet.toFixed(1)),
    poolImpactCap: parseFloat((impactAnalysis.sweetSpot || 0).toFixed(1)),
    effectiveMultiplier: parseFloat(evMultiplier.toFixed(2)),
    expectedValue: parseFloat(ev.toFixed(2)),
    poolImpact: impactAnalysis,
    reason: buildReason(recommended, kellyBet, maxBet, impactAnalysis, edge, bankroll)
  };
}

/**
 * Analyze how our bet impacts the pool odds
 * 
 * Returns the "sweet spot" — largest bet where we still keep >70% of
 * the edge we'd have with a tiny bet.
 */
function analyzePoolImpact(ourPool, otherPool, fairProb, bankroll) {
  const totalPool = ourPool + otherPool;
  if (totalPool === 0) {
    return { sweetSpot: 0, impacts: [], reason: 'empty pool' };
  }

  // Test bet sizes: 1%, 2%, 5%, 10%, 15%, 20%, 30%, 50% of pool
  const testFractions = [0.01, 0.02, 0.05, 0.10, 0.15, 0.20, 0.30, 0.50];
  const impacts = [];

  // Baseline: tiny bet payout multiplier
  const tinyBetMultiplier = (totalPool * 0.97) / ourPool;
  const tinyBetEV = fairProb * tinyBetMultiplier - 1; // EV per unit

  for (const frac of testFractions) {
    const betAmount = totalPool * frac;
    if (betAmount > bankroll) continue;

    // After our bet, pool changes
    const newOurPool = ourPool + betAmount;
    const newTotal = totalPool + betAmount;

    // Our payout multiplier with the bet
    const multiplier = (newTotal * 0.97) / newOurPool;
    const evPerUnit = fairProb * multiplier - 1;
    const edgeRetained = tinyBetEV > 0 ? (evPerUnit / tinyBetEV) : 0;

    impacts.push({
      betAmount: parseFloat(betAmount.toFixed(1)),
      poolFraction: (frac * 100).toFixed(0) + '%',
      multiplier: parseFloat(multiplier.toFixed(3)),
      evPerUnit: parseFloat(evPerUnit.toFixed(4)),
      edgeRetained: parseFloat((edgeRetained * 100).toFixed(1)) + '%'
    });
  }

  // Sweet spot: largest bet that retains >70% of tiny-bet edge
  let sweetSpot = 0;
  for (const imp of impacts) {
    const retained = parseFloat(imp.edgeRetained);
    if (retained >= 70) {
      sweetSpot = imp.betAmount;
    }
  }

  return {
    sweetSpot,
    tinyBetMultiplier: parseFloat(tinyBetMultiplier.toFixed(3)),
    tinyBetEV: parseFloat(tinyBetEV.toFixed(4)),
    impacts
  };
}

/**
 * Build human-readable reason string
 */
function buildReason(recommended, kellyBet, maxBet, impact, edge, bankroll) {
  if (recommended === 0) {
    if (edge <= 0) return 'No positive edge detected';
    if (bankroll <= 0) return 'No bankroll available';
    return 'Edge too small for minimum bet size';
  }

  const parts = [];
  
  if (recommended === kellyBet) {
    parts.push('sized by quarter-Kelly');
  } else if (recommended === maxBet) {
    parts.push('capped at 15% bankroll limit');
  } else if (impact.sweetSpot > 0 && recommended <= impact.sweetSpot + 0.1) {
    parts.push('capped by pool impact (retaining >70% edge)');
  }

  const poolPct = impact.tinyBetMultiplier > 0 
    ? ((recommended / (impact.tinyBetMultiplier * recommended)) * 100).toFixed(0)
    : '?';

  return parts.join(', ') || 'standard sizing';
}

module.exports = { calculateBetSize, analyzePoolImpact };

/**
 * Price Feed Module
 * Fetches current market prices for edge analysis
 */

const COINGECKO_IDS = {
  'BTC': 'bitcoin',
  'ETH': 'ethereum',
  'SOL': 'solana',
  'BNB': 'binancecoin',
  'ADA': 'cardano',
  'XRP': 'ripple',
  'DOT': 'polkadot',
  'AVAX': 'avalanche-2',
  'LINK': 'chainlink',
  'MATIC': 'matic-network',
  'NEAR': 'near',
  'ATOM': 'cosmos',
  'UNI': 'uniswap',
  'AAVE': 'aave',
  'ARB': 'arbitrum',
  'OP': 'optimism',
  'SUI': 'sui',
  'APT': 'aptos',
  'DOGE': 'dogecoin',
  'SHIB': 'shiba-inu',
  'PEPE': 'pepe',
  'INJ': 'injective-protocol',
  'FIL': 'filecoin',
  'GRT': 'the-graph',
  'MKR': 'maker',
  'CRV': 'curve-dao-token',
  'LDO': 'lido-dao',
  'RENDER': 'render-token',
  'PENDLE': 'pendle',
  'SEI': 'sei-network',
  'TIA': 'celestia',
  'FET': 'fetch-ai',
  'WIF': 'dogwifcoin',
  'BONK': 'bonk',
};

// For stocks/forex/commodities, we use a free fallback
const YAHOO_SYMBOLS = {
  'AAPL': 'AAPL', 'TSLA': 'TSLA', 'GOOGL': 'GOOGL', 'MSFT': 'MSFT',
  'AMZN': 'AMZN', 'META': 'META', 'NVDA': 'NVDA', 'AMD': 'AMD',
  'NFLX': 'NFLX', 'COIN': 'COIN', 'MSTR': 'MSTR', 'JPM': 'JPM',
  'V': 'V', 'DIS': 'DIS', 'BA': 'BA', 'SPY': 'SPY',
  'XAU': 'GC=F', 'XAG': 'SI=F', 'WTI': 'CL=F',
  'EUR/USD': 'EURUSD=X', 'GBP/USD': 'GBPUSD=X', 'USD/JPY': 'USDJPY=X',
};

// Known feed ID → symbol mapping (extracted from Quasdaq frontend)
const FEED_ID_TO_SYMBOL = {
  'BTCUSD': 'BTC', 'ETHUSD': 'ETH', 'SOLUSD': 'SOL', 'BNBUSD': 'BNB',
  'ADAUSD': 'ADA', 'XRPUSD': 'XRP', 'DOTUSD': 'DOT', 'AVAXUSD': 'AVAX',
  'LINKUSD': 'LINK', 'MATICUSD': 'MATIC', 'NEARUSD': 'NEAR', 'ATOMUSD': 'ATOM',
  'UNIUSD': 'UNI', 'AAVEUSD': 'AAVE', 'ARBUSD': 'ARB', 'OPUSD': 'OP',
  'SUIUSD': 'SUI', 'APTUSD': 'APT', 'DOGEUSD': 'DOGE', 'SHIBUSD': 'SHIB',
  'PEPEUSD': 'PEPE', 'INJUSD': 'INJ', 'FILUSD': 'FIL', 'GRTUSD': 'GRT',
  'MKRUSD': 'MKR', 'CRVUSD': 'CRV', 'LDOUSD': 'LDO', 'RENDERUSD': 'RENDER',
  'PENDLEUSD': 'PENDLE', 'SEIUSD': 'SEI', 'TIAUSD': 'TIA', 'FETUSD': 'FET',
  'WIFUSD': 'WIF', 'BONKUSD': 'BONK',
  'SPY': 'SPY', 'AAPL': 'AAPL', 'TSLA': 'TSLA', 'GOOGL': 'GOOGL',
  'MSFT': 'MSFT', 'AMZN': 'AMZN', 'META': 'META', 'NVDA': 'NVDA',
  'AMD': 'AMD', 'NFLX': 'NFLX', 'COIN': 'COIN', 'MSTR': 'MSTR',
  'XAUUSD': 'XAU', 'XAGUSD': 'XAG', 'WTIUSD': 'WTI',
  'EURUSD': 'EUR/USD', 'GBPUSD': 'GBP/USD', 'USDJPY': 'USD/JPY',
};

// Simple in-memory cache (60s TTL)
const priceCache = {};
const CACHE_TTL_MS = 60000;

function getCached(key) {
  const entry = priceCache[key];
  if (entry && Date.now() - entry.ts < CACHE_TTL_MS) return entry.data;
  return null;
}
function setCache(key, data) {
  priceCache[key] = { data, ts: Date.now() };
}

/**
 * Fetch crypto prices from CoinGecko (free, no key needed)
 * Results are cached per-symbol for CACHE_TTL_MS
 */
async function fetchCryptoPrices(symbols) {
  // Check cache first — only fetch what's missing
  const needed = symbols.filter(s => !getCached(`price:${s}`) && COINGECKO_IDS[s]);
  
  // Return cached if nothing new needed
  if (needed.length === 0) {
    const result = {};
    for (const s of symbols) {
      const c = getCached(`price:${s}`);
      if (c) result[s] = c;
    }
    return result;
  }

  const ids = needed.map(s => COINGECKO_IDS[s]).filter(Boolean);
  if (ids.length === 0) return {};

  try {
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd&include_24hr_change=true`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
    const data = await res.json();

    const result = {};
    for (const [symbol, cgId] of Object.entries(COINGECKO_IDS)) {
      if (data[cgId]) {
        const entry = {
          price: data[cgId].usd,
          change24h: data[cgId].usd_24h_change,
          source: 'coingecko'
        };
        result[symbol] = entry;
        setCache(`price:${symbol}`, entry);
      }
    }
    
    // Also include anything already cached
    for (const s of symbols) {
      if (!result[s]) {
        const c = getCached(`price:${s}`);
        if (c) result[s] = c;
      }
    }
    
    return result;
  } catch (e) {
    console.error('CoinGecko fetch failed:', e.message);
    // Return whatever we have cached
    const result = {};
    for (const s of symbols) {
      const c = getCached(`price:${s}`);
      if (c) result[s] = c;
    }
    return result;
  }
}

/**
 * Fetch stock/commodity/forex prices via a free proxy
 * Falls back to a simple scrape approach
 */
async function fetchTradFiPrice(symbol) {
  const yahooSym = YAHOO_SYMBOLS[symbol];
  if (!yahooSym) return null;

  try {
    // Use Yahoo Finance v8 quote endpoint
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=1d&interval=1m`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    const meta = data.chart?.result?.[0]?.meta;
    if (!meta) return null;
    
    return {
      price: meta.regularMarketPrice || meta.previousClose,
      change24h: meta.regularMarketPrice && meta.chartPreviousClose
        ? ((meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose * 100)
        : null,
      source: 'yahoo'
    };
  } catch (e) {
    return null;
  }
}

/**
 * Resolve a feedId (bytes32 from on-chain) to a human symbol
 */
function feedIdToSymbol(feedIdHex) {
  // feedId on-chain is keccak256(lowercase(feedId_string))
  // We need to try matching against known feed IDs
  // The Quasdaq frontend does: keccak256(toUtf8Bytes(feedId.toLowerCase()))
  // We'll match by trying known IDs
  for (const [feedStr, symbol] of Object.entries(FEED_ID_TO_SYMBOL)) {
    // We can't reverse keccak, so we precompute
    // For now, the market question usually contains the asset name
    // This is a helper — the main analysis will parse questions
  }
  return null;
}

/**
 * Extract asset symbol from a market question string
 * e.g. "Will Ethereum be above $2,000 by Mar 12?" → "ETH"
 */
function parseQuestionForAsset(question) {
  const nameToSymbol = {
    'bitcoin': 'BTC', 'ethereum': 'ETH', 'solana': 'SOL', 'bnb': 'BNB',
    'cardano': 'ADA', 'xrp': 'XRP', 'polkadot': 'DOT', 'avalanche': 'AVAX',
    'chainlink': 'LINK', 'polygon': 'MATIC', 'near': 'NEAR', 'cosmos': 'ATOM',
    'uniswap': 'UNI', 'aave': 'AAVE', 'arbitrum': 'ARB', 'optimism': 'OP',
    'sui': 'SUI', 'aptos': 'APT', 'dogecoin': 'DOGE', 'shiba': 'SHIB',
    'pepe': 'PEPE', 'injective': 'INJ', 'filecoin': 'FIL', 'the graph': 'GRT',
    'maker': 'MKR', 'curve': 'CRV', 'lido': 'LDO', 'render': 'RENDER',
    'pendle': 'PENDLE', 'sei': 'SEI', 'celestia': 'TIA', 'fetch': 'FET',
    'dogwifhat': 'WIF', 'bonk': 'BONK',
    'spdr s&p 500': 'SPY', 's&p 500 etf': 'SPY', 'apple': 'AAPL',
    'tesla': 'TSLA', 'google': 'GOOGL', 'alphabet': 'GOOGL', 'microsoft': 'MSFT',
    'amazon': 'AMZN', 'meta': 'META', 'nvidia': 'NVDA', 'amd': 'AMD',
    'netflix': 'NFLX', 'coinbase': 'COIN', 'microstrategy': 'MSTR',
    'gold': 'XAU', 'silver': 'XAG', 'crude oil': 'WTI',
    'euro': 'EUR/USD',
  };

  const lq = question.toLowerCase();
  for (const [name, symbol] of Object.entries(nameToSymbol)) {
    if (lq.includes(name)) return symbol;
  }
  return null;
}

/**
 * Extract strike price from question
 * e.g. "Will Ethereum be above $2,035 by Mar 10?" → 2035
 */
function parseQuestionForStrike(question) {
  const match = question.match(/\$([0-9,]+(?:\.[0-9]+)?)/);
  if (match) {
    return parseFloat(match[1].replace(/,/g, ''));
  }
  return null;
}

/**
 * Get current price for a symbol (crypto or tradfi) — cached
 */
async function getCurrentPrice(symbol) {
  const cached = getCached(`price:${symbol}`);
  if (cached) return cached;

  let result = null;
  if (COINGECKO_IDS[symbol]) {
    const prices = await fetchCryptoPrices([symbol]);
    result = prices[symbol] || null;
  } else if (YAHOO_SYMBOLS[symbol]) {
    result = await fetchTradFiPrice(symbol);
  }
  
  if (result) setCache(`price:${symbol}`, result);
  return result;
}

module.exports = {
  fetchCryptoPrices, fetchTradFiPrice, getCurrentPrice,
  parseQuestionForAsset, parseQuestionForStrike,
  FEED_ID_TO_SYMBOL, COINGECKO_IDS
};

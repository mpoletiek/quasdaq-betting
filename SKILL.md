# Quasdaq Auto-Trader Skill

An autonomous trading skill for Quasdaq prediction markets on Quai Network. This skill scans markets for trading edges, places bets automatically, tracks positions, and claims winnings.

## Quick Start

### Prerequisites

- Node.js 18+
- QUAI tokens for trading
- Access to Quai Network RPC

### Installation

```bash
# Clone or copy this skill to your skills directory
cp -r quasdaq-auto-trader-skill ~/.openclaw/skills/

# Install dependencies
cd ~/.openclaw/skills/quasdaq-auto-trader-skill
npm install
```

### Configuration

Set environment variables or create a `wallet.json` file:

```bash
# Option 1: Environment variables
export QUAI_WALLET_ADDRESS="0xYourWalletAddress"
export QUAI_PRIVATE_KEY="0xYourPrivateKey"
export QUAI_RPC_URL="https://rpc.quai.network"

# Option 2: wallet.json file
cat > wallet.json << EOF
{
  "address": "0xYourWalletAddress",
  "privateKey": "0xYourPrivateKey",
  "rpcUrl": "https://rpc.quai.network",
  "chainId": 9
}
EOF
```

**Security Note:** Never commit `wallet.json` to version control. Add it to `.gitignore`.

## Usage

### Run Auto-Trader

```bash
# Run once
node auto.js

# Or use the runner with cron-style scheduling
node run.js
```

### CLI Commands

```bash
# Check prices
node prices.js

# Analyze market opportunities
node analyzer.js

# View bet performance
node tracker.js performance
node tracker.js list

# Update bet statuses
node tracker.js update
```

### Available Markets

The auto-trader monitors these feeds by default:
- BTC-USD (Coinbase)
- ETH-USD (Coinbase)
- SOL-USD (Coinbase)
- SPY (Yahoo Finance)

## How It Works

### Market Analysis

1. Fetches current prices from configured feeds
2. Queries Quasdaq for active prediction markets
3. Calculates implied probability vs actual probability
4. Identifies edges where odds are favorable

### Betting Logic

- **Edge Calculation**: Compares market odds to real probabilities
- **Position Sizing**: Uses Kelly Criterion with fraction (default: 0.25)
- **Max Bet**: Configurable maximum bet size (default: 10 QUAI)
- **Waiting**: Only bets when edge > 20% and time to resolution > 6 hours

### Tracking

- All bets stored in `bets.json`
- Auto-updates resolution status
- Claims winnings automatically when markets resolve

## Configuration

Edit `auto.js` to customize:

```javascript
const CONFIG = {
  MIN_EDGE: 0.20,          // Minimum edge to place bet (20%)
  MIN_TIME_TO_RESOLVE: 6,  // Hours before resolution
  MAX_BET: 10,             // Maximum bet in QUAI
  KELLY_FRACTION: 0.25,    // Kelly criterion fraction
  FEEDS: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'SPY'],
  FACTORY_ADDRESS: '0x0069755b194816077b12B1033cD8DCDA0003f1bC'
};
```

## Files

| File | Description |
|------|-------------|
| `auto.js` | Main auto-trader logic |
| `analyzer.js` | Market analysis and opportunity finding |
| `prices.js` | Price fetching from various feeds |
| `sizing.js` | Position sizing (Kelly Criterion) |
| `watcher.js` | Monitors markets for resolution |
| `tracker.js` | Bet tracking and performance stats |
| `wallet.js` | Wallet configuration |
| `run.js` | Runner for cron-style execution |
| `abis/` | Solidity contract ABIs |

## Quasdaq Contracts

- **Factory**: `0x0069755b194816077b12B1033cD8DCDA0003f1bC`
- **Explorer**: https://quaiscan.io

## Cron Integration

Add to your OpenClaw crons for automated trading:

```javascript
// In your cron configuration
{
  name: 'Quasdaq Auto-Trader',
  schedule: { kind: 'cron', expr: '*/10 * * * *' },
  payload: { 
    kind: 'agentTurn', 
    message: 'Run quasdaq auto-trader: node ~/path/to/auto.js' 
  },
  sessionTarget: 'isolated'
}
```

## Risk Warning

- Prediction market trading is highly speculative
- Only trade with tokens you can afford to lose
- Past performance does not guarantee future results
- Always review auto-trades before they execute

## License

MIT
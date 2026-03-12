/**
 * Wallet configuration for Quasdaq Auto-Trader
 * 
 * CONFIGURATION: Set these environment variables before running:
 * 
 * QUAI_WALLET_ADDRESS - Your Quai wallet address (0x...)
 * QUAI_PRIVATE_KEY - Your private key (0x...) - NOT the mnemonic
 * QUAI_RPC_URL - RPC endpoint (default: https://rpc.quai.network)
 * QUAI_CHAIN_ID - Chain ID (default: 9 for Cyprus-1)
 * 
 * Or create a wallet.json file in the format:
 * {
 *   "address": "0x...",
 *   "privateKey": "0x...",
 *   "rpcUrl": "https://rpc.quai.network",
 *   "chainId": 9
 * }
 */

const fs = require('fs');
const path = require('path');

class Wallet {
  constructor() {
    this.address = process.env.QUAI_WALLET_ADDRESS;
    this.privateKey = process.env.QUAI_PRIVATE_KEY;
    this.rpcUrl = process.env.QUAI_RPC_URL || 'https://rpc.quai.network';
    this.chainId = parseInt(process.env.QUAI_CHAIN_ID || '9', 10);
    
    // Try to load from wallet.json if env vars not set
    if (!this.address || !this.privateKey) {
      const walletPath = path.join(__dirname, 'wallet.json');
      if (fs.existsSync(walletPath)) {
        try {
          const walletData = JSON.parse(fs.readFileSync(walletPath, 'utf8'));
          this.address = this.address || walletData.address;
          this.privateKey = this.privateKey || walletData.privateKey;
          this.rpcUrl = this.rpcUrl || walletData.rpcUrl || 'https://rpc.quai.network';
          this.chainId = this.chainId || walletData.chainId || 9;
        } catch (e) {
          console.error('Error loading wallet.json:', e.message);
        }
      }
    }
    
    if (!this.address || !this.privateKey) {
      throw new Error('Wallet not configured. Set QUAI_WALLET_ADDRESS and QUAI_PRIVATE_KEY environment variables, or create wallet.json');
    }
  }
  
  getAddress() {
    return this.address;
  }
  
  getPrivateKey() {
    return this.privateKey;
  }
  
  getRpcUrl() {
    return this.rpcUrl;
  }
  
  getChainId() {
    return this.chainId;
  }
}

module.exports = Wallet;
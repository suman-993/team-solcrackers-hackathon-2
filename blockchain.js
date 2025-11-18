// File: blockchain.js
const crypto = require('crypto');
const fs = require('fs');
const CHAIN_FILE = 'chain.json';

class Block {
  constructor(index, data, previousHash) {
    this.index = index;
    this.timestamp = Date.now();
    this.data = data;
    this.previousHash = previousHash;
    this.hash = this.calculateHash();
  }

  /**
   * Calculates the hash (fingerprint) of the block's contents.
   * Sorting the data keys ensures a consistent hash.
   */
  calculateHash() {
    // We must sort the keys to ensure consistent hashes
    const dataString = JSON.stringify(this.data, Object.keys(this.data).sort());
    
    const blockString =
      this.index.toString() +
      this.timestamp.toString() +
      dataString +
      this.previousHash;
      
    return crypto.createHash('sha256').update(blockString).digest('hex');
  }
}

class Blockchain {
  constructor() {
    this.chain = [this.createGenesisBlock()];
    this.loadFromFile(); // Load saved chain on start
  }

  createGenesisBlock() {
    return new Block(0, { type: "Genesis Block", info: "Chain Initialized" }, "0");
  }

  getLatestBlock() {
    return this.chain[this.chain.length - 1];
  }

  /**
   * Adds a new block (event) to the chain and saves to file.
   */
  addBlock(data) {
    const latestBlock = this.getLatestBlock();
    const newBlock = new Block(
      latestBlock.index + 1,
      data,
      latestBlock.hash
    );
    this.chain.push(newBlock);
    this._saveToFile(); // Save every time a block is added
  }

  /**
   * This is the ANTI-CORRUPTION check.
   * It loops through the whole chain to see if any data has been changed.
   */
  isChainValid() {
    for (let i = 1; i < this.chain.length; i++) {
      const currentBlock = this.chain[i];
      const previousBlock = this.chain[i - 1];

      // 1. Check if the block's stored hash is still correct
      // If this fails, it means 'data' was tampered with!
      if (currentBlock.hash !== currentBlock.calculateHash()) {
        console.error(`Data tampered in Block #${currentBlock.index}!`);
        return false;
      }

      // 2. Check if the block points to the correct previous block
      // If this fails, the chain's link is broken.
      if (currentBlock.previousHash !== previousBlock.hash) {
        console.error(`Chain link broken at Block #${currentBlock.index}!`);
        return false;
      }
    }
    return true; // Chain is valid
  }

  // --- HELPER FUNCTIONS ---

  /**
   * Finds the *original* tender creation block.
   */
  findTenderBlock(tenderId) {
    // Loop backwards, it's faster
    for (let i = this.chain.length - 1; i >= 0; i--) {
        const block = this.chain[i];
        if (block.data && block.data.type === 'tender' && block.data.id === tenderId) {
            return block;
        }
    }
    return null;
  }

  /**
   * Saves the entire chain to a JSON file.
   */
  _saveToFile() {
    try {
      fs.writeFileSync(CHAIN_FILE, JSON.stringify(this.chain, null, 2));
    } catch (err) {
      console.error('Failed to save chain to file:', err);
    }
  }

  /**
   * Loads the chain from a JSON file on startup.
   */
  loadFromFile() {
    try {
      if (fs.existsSync(CHAIN_FILE)) {
        const data = fs.readFileSync(CHAIN_FILE);
        const savedChain = JSON.parse(data);
        
        // We must re-create instances of Block to get the methods back
        this.chain = savedChain.map(b => {
            const block = new Block(b.index, b.data, b.previousHash);
            block.timestamp = b.timestamp;
            block.hash = b.hash;
            return block;
        });

        // After loading, always check integrity
        if (this.isChainValid()) {
            console.log(`Chain loaded from ${CHAIN_FILE} and is valid.`);
        } else {
            console.error(`Loaded chain from ${CHAIN_FILE} is INVALID. Check for tampering.`);
            // Handle this error (e.g., reset chain)
        }
      }
    } catch (err) {
      console.error('Failed to load chain from file:', err);
      this.chain = [this.createGenesisBlock()];
    }
  }
}

module.exports = Blockchain;
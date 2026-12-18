const { EventEmitter } = require('events');
const { JsonRpcProvider, Contract } = require('ethers');

const MARKET_FACTORY_ABI = [
  'event MarketCreated(address indexed market, address indexed creator, address indexed collateralToken, uint256 resolutionDeadline)',
];

const COMPONENT_ID = 'market-factory';
const MAX_LOOKBACK_BLOCKS = 1000;

function resolveOptions(options = {}) {
  return {
    service: options.service || null,
    io: options.io || null,
    logger: options.logger || console,
    rpcUrl:
      options.rpcUrl ||
      process.env.RPC_URL ||
      process.env.BLOCKCHAIN_RPC_URL ||
      'http://127.0.0.1:8545',
    contractAddress:
      options.contractAddress ||
      process.env.MARKET_FACTORY_ADDRESS ||
      process.env.MARKET_FACTORY_CONTRACT_ADDRESS ||
      process.env.MARKET_CONTRACT_ADDRESS ||
      '',
    pollIntervalMs: options.pollIntervalMs != null ? options.pollIntervalMs : 15000,
    fromBlock: options.fromBlock != null ? options.fromBlock : null,
  };
}

class MarketFactoryEventsWatcher extends EventEmitter {
  constructor(options = {}) {
    super();
    const config = resolveOptions(options);
    this.service = config.service;
    this.io = config.io;
    this.logger = config.logger;
    this.rpcUrl = config.rpcUrl;
    this.contractAddress = config.contractAddress;
    this.pollIntervalMs = config.pollIntervalMs;
    this.fromBlock = config.fromBlock;
    this._running = false;
    this._provider = null;
    this._contract = null;
    this._timer = null;
    this._lastBlock = null;
    this._lastBlockHash = null;
    this._lastError = null;
    this._eventsSeen = 0;
    this._checkpoints = [];
  }

  async _registerComponent() {
    if (!this.service) return;
    try {
      await this.service.registerComponent(
        COMPONENT_ID,
        { contractAddress: this.contractAddress, rpcUrl: this.rpcUrl },
        this.pollIntervalMs,
      );
    } catch (err) {
      this.logger.warn(`[MarketFactoryEvents] registerComponent failed: ${err.message}`);
    }
  }

  async _connect() {
    this._provider = new JsonRpcProvider(this.rpcUrl);
    this._provider.on('error', (err) => {
      this._lastError = err;
      this.logger.warn(`[MarketFactoryEvents] RPC error: ${err.message}`);
    });
    this._contract = new Contract(this.contractAddress, MARKET_FACTORY_ABI, this._provider);
    const current = await this._provider.getBlockNumber();
    if (this._lastBlock == null) {
      this._lastBlock =
        this.fromBlock != null
          ? this.fromBlock
          : Math.max(0, current - MAX_LOOKBACK_BLOCKS);
      try {
        const block = await this._provider.getBlock(this._lastBlock);
        this._lastBlockHash = block ? block.hash : null;
        if (this._lastBlockHash) {
          this._recordCheckpoint(this._lastBlock, this._lastBlockHash);
        }
      } catch (err) {
        this.logger.warn(`[MarketFactoryEvents] getBlock(${this._lastBlock}) failed: ${err.message}`);
      }
    }
    this.logger.info(`[MarketFactoryEvents] watching ${this.contractAddress} on ${this.rpcUrl} (block ${current})`);
  }

  _recordCheckpoint(blockNumber, blockHash) {
    if (blockNumber == null || !blockHash) return;
    const existing = this._checkpoints.find((cp) => cp.blockNumber === blockNumber);
    if (existing) {
      existing.blockHash = blockHash;
    } else {
      this._checkpoints.push({ blockNumber, blockHash });
      this._checkpoints.sort((a, b) => a.blockNumber - b.blockNumber);
    }
    if (this._checkpoints.length > MAX_LOOKBACK_BLOCKS) {
      this._checkpoints.splice(0, this._checkpoints.length - MAX_LOOKBACK_BLOCKS);
    }
  }

  async _verifyCheckpoint() {
    if (this._lastBlock == null || !this._lastBlockHash) return null;
    let block;
    try {
      block = await this._provider.getBlock(this._lastBlock);
    } catch (err) {
      this.logger.warn(`[MarketFactoryEvents] checkpoint getBlock(${this._lastBlock}) failed: ${err.message}`);
      return null;
    }
    const actualHash = block ? block.hash : null;
    if (actualHash && actualHash === this._lastBlockHash) {
      return null;
    }

    const expectedHash = this._lastBlockHash;
    const fromBlock = this._lastBlock;
    this.logger.warn(
      `[MarketFactoryEvents] reorg detected at block ${fromBlock}: expected ${expectedHash}, got ${actualHash}`,
    );

    // Walk back to the last known-good checkpoint.
    let rewindTo = null;
    const minBlock = Math.max(0, fromBlock - MAX_LOOKBACK_BLOCKS);
    for (let i = this._checkpoints.length - 1; i >= 0; i -= 1) {
      const cp = this._checkpoints[i];
      if (cp.blockNumber >= fromBlock) continue;
      if (cp.blockNumber < minBlock) break;
      try {
        const cpBlock = await this._provider.getBlock(cp.blockNumber);
        if (cpBlock && cpBlock.hash === cp.blockHash) {
          rewindTo = cp;
          break;
        }
      } catch (err) {
        this.logger.warn(`[MarketFactoryEvents] reorg walk getBlock(${cp.blockNumber}) failed: ${err.message}`);
      }
    }

    if (rewindTo) {
      this._lastBlock = rewindTo.blockNumber;
      this._lastBlockHash = rewindTo.blockHash;
      this._checkpoints = this._checkpoints.filter((cp) => cp.blockNumber <= rewindTo.blockNumber);
    } else {
      this._lastBlock = minBlock;
      this._lastBlockHash = null;
      this._checkpoints = this._checkpoints.filter((cp) => cp.blockNumber < minBlock);
    }

    this.emit('reorg', { fromBlock, expectedHash, actualHash, rewindTo: this._lastBlock });
    return { fromBlock, expectedHash, actualHash, rewindTo: this._lastBlock };
  }

  async start() {
    if (this._running) {
      return { started: true, alreadyRunning: true };
    }
    if (!this.contractAddress) {
      this.logger.warn(
        '[MarketFactoryEvents] MARKET_FACTORY_ADDRESS not configured; MarketFactory events will not be forwarded to the heartbeat system.',
      );
      this.emit('skipped', { reason: 'missing MARKET_FACTORY_ADDRESS' });
      return { started: false, reason: 'missing MARKET_FACTORY_ADDRESS' };
    }

    this._running = true;
    try {
      await this._connect();
    } catch (err) {
      this._lastError = err;
      this.logger.warn(
        `[MarketFactoryEvents] RPC ${this.rpcUrl} unreachable (${err.message}); will keep retrying every ${this.pollIntervalMs}ms`,
      );
      this._provider = null;
      this._contract = null;
    }

    await this._registerComponent();

    this._timer = setInterval(() => {
      this.poll().catch((err) => {
        this._lastError = err;
        this.logger.warn(`[MarketFactoryEvents] poll failed: ${err.message}`);
      });
    }, this.pollIntervalMs);
    if (this._timer.unref) {
      this._timer.unref();
    }

    this.poll().catch((err) => {
      this._lastError = err;
      this.logger.warn(`[MarketFactoryEvents] initial poll failed: ${err.message}`);
    });

    this.emit('started', { rpcUrl: this.rpcUrl, contractAddress: this.contractAddress });
    return { started: true };
  }

  async poll() {
    if (!this._running) return [];
    if (!this._contract || !this._provider) {
      try {
        await this._connect();
      } catch (err) {
        this._lastError = err;
        return [];
      }
    }

    let current;
    try {
      current = await this._provider.getBlockNumber();
    } catch (err) {
      this._lastError = err;
      this.logger.warn(`[MarketFactoryEvents] getBlockNumber failed: ${err.message}`);
      return [];
    }

    await this._verifyCheckpoint();

    const from = this._lastBlock != null ? this._lastBlock + 1 : Math.max(0, current - MAX_LOOKBACK_BLOCKS);
    if (from > current) {
      this._lastBlock = current;
      try {
        const block = await this._provider.getBlock(current);
        if (block && block.hash) {
          this._lastBlockHash = block.hash;
          this._recordCheckpoint(current, block.hash);
        }
      } catch (err) {
        this.logger.warn(`[MarketFactoryEvents] getBlock(${current}) failed: ${err.message}`);
      }
      return [];
    }

    let logs = [];
    try {
      logs = await this._contract.queryFilter('MarketCreated', from, current);
    } catch (err) {
      this._lastError = err;
      this.logger.warn(`[MarketFactoryEvents] queryFilter failed (${err.message}); skipping cycle`);
      return [];
    }

    const events = [];
    for (const log of logs) {
      const event = {
        market: log.args.market,
        creator: log.args.creator,
        collateralToken: log.args.collateralToken,
        resolutionDeadline: log.args.resolutionDeadline ? log.args.resolutionDeadline.toString() : '0',
        blockNumber: log.blockNumber,
        blockHash: log.blockHash || null,
        transactionHash: log.transactionHash,
      };
      events.push(event);
      this._eventsSeen += 1;
      this.emit('marketCreated', event);

      if (this.io) {
        this.io.emit('market:created', { componentId: COMPONENT_ID, event });
      }

      if (this.service) {
        try {
          await this.service.beat(COMPONENT_ID, {
            market: event.market,
            creator: event.creator,
            collateralToken: event.collateralToken,
            resolutionDeadline: event.resolutionDeadline,
            blockNumber: event.blockNumber,
            blockHash: event.blockHash,
          });
        } catch (err) {
          this.logger.warn(`[MarketFactoryEvents] beat failed: ${err.message}`);
        }
      }
    }

    this._lastBlock = current;
    try {
      const block = await this._provider.getBlock(current);
      if (block && block.hash) {
        this._lastBlockHash = block.hash;
        this._recordCheckpoint(current, block.hash);
      }
    } catch (err) {
      this.logger.warn(`[MarketFactoryEvents] getBlock(${current}) failed: ${err.message}`);
    }
    return events;
  }

  stop() {
    this._running = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this.emit('stopped');
  }

  status() {
    return {
      running: this._running,
      rpcUrl: this.rpcUrl,
      contractAddress: this.contractAddress,
      lastBlock: this._lastBlock,
      lastBlockHash: this._lastBlockHash,
      eventsSeen: this._eventsSeen,
      lastError: this._lastError ? this._lastError.message : null,
    };
  }
}

function createMarketFactoryWatcher(options = {}) {
  return new MarketFactoryEventsWatcher(options);
}

module.exports = {
  MarketFactoryEventsWatcher,
  createMarketFactoryWatcher,
  MARKET_FACTORY_ABI,
  COMPONENT_ID,
};
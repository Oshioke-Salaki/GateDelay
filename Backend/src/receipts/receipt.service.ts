import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { BlockchainService } from '../blockchain/blockchain.service';
import { TransactionReceipt, ReceiptData } from './receipt.entity';
import { GenerateReceiptDto, SearchReceiptsDto } from './receipt.dto';

@Injectable()
export class ReceiptService implements OnModuleInit {
  constructor(
    @InjectModel('Receipt') private readonly receipts: Model<TransactionReceipt>,
    private readonly blockchain: BlockchainService,
  ) {}

  async onModuleInit() {
    // Enforce uniqueness before accepting requests, including when autoIndex is disabled.
    await this.receipts.createIndexes();
  }

  private async providerFor(chainId: number) {
    const provider = this.blockchain.getProvider();
    const network = await provider.getNetwork();
    if (network.chainId !== BigInt(chainId)) {
      throw new BadRequestException('Receipt chain does not match the configured blockchain provider');
    }
    return provider;
  }

  async generateReceipt(dto: GenerateReceiptDto): Promise<TransactionReceipt> {
    await this.providerFor(dto.chainId);
    const key = {
      chainId: dto.chainId,
      transactionHash: dto.transactionHash.toLowerCase(),
      eventIndex: dto.eventIndex ?? -1,
    };
    try {
      const receipt = await this.receipts.create({
        ...dto, ...key, id: uuidv4(), status: 'pending', timestamp: new Date(),
      });
      return receipt.toObject();
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const existing = await this.receipts.findOne(key).lean().exec();
      if (existing && existing.userId === dto.userId && existing.marketId === dto.marketId &&
          existing.amount === dto.amount && existing.type === dto.type) return existing;
      throw new ConflictException('A receipt already exists for this chain, transaction and event');
    }
  }

  private async refreshWithEvidence(receiptId: string): Promise<ReceiptData> {
    const receipt = await this.getReceipt(receiptId);
    const provider = await this.providerFor(receipt.chainId);
    const evidence = await provider.getTransactionReceipt(receipt.transactionHash);
    let confirmations = 0;
    const fields: Partial<TransactionReceipt> = { status: 'pending' };
    const unset: Record<string, 1> = {
      blockNumber: 1, blockHash: 1, gasUsed: 1, gasPrice: 1, confirmedAt: 1,
    };

    if (evidence) {
      const [block, head] = await Promise.all([
        provider.getBlock(evidence.blockNumber), provider.getBlockNumber(),
      ]);
      if (evidence.hash.toLowerCase() !== receipt.transactionHash ||
          !block || block.hash !== evidence.blockHash || head < evidence.blockNumber ||
          (evidence.status !== 0 && evidence.status !== 1)) {
        throw new ServiceUnavailableException('Provider returned inconsistent transaction evidence');
      }
      if (evidence.status === 1 && receipt.eventIndex >= 0 &&
          !evidence.logs.some((log) => log.index === receipt.eventIndex)) {
        throw new ConflictException('Recorded event is absent from the transaction');
      }
      fields.status = evidence.status === 1 ? 'confirmed' : 'failed';
      fields.blockNumber = evidence.blockNumber;
      fields.blockHash = evidence.blockHash;
      fields.gasUsed = evidence.gasUsed.toString();
      // ethers exposes the effective price paid, including EIP-1559 transactions.
      fields.gasPrice = evidence.gasPrice.toString();
      for (const name of ['blockNumber', 'blockHash', 'gasUsed', 'gasPrice']) delete unset[name];
      if (fields.status === 'confirmed') {
        fields.confirmedAt = receipt.blockHash === evidence.blockHash && receipt.confirmedAt
          ? receipt.confirmedAt : new Date(block.timestamp * 1000);
        delete unset.confirmedAt;
      }
      confirmations = head - evidence.blockNumber + 1;
    }

    // Compare the observed state so concurrent refreshes cannot overwrite newer evidence.
    const updated = await this.receipts.findOneAndUpdate(
      { id: receiptId, status: receipt.status, blockHash: receipt.blockHash ?? null },
      { $set: fields, $unset: unset }, { new: true },
    ).lean().exec();
    if (!updated) throw new ConflictException('Receipt changed during verification; retry the request');
    return {
      receipt: updated,
      blockchainData: {
        confirmations,
        gasUsed: updated.gasUsed ?? '0',
        gasPrice: updated.gasPrice ?? '0',
        transactionFee: (BigInt(updated.gasUsed ?? '0') * BigInt(updated.gasPrice ?? '0')).toString(),
      },
    };
  }

  async refreshReceipt(receiptId: string): Promise<TransactionReceipt> {
    return (await this.refreshWithEvidence(receiptId)).receipt;
  }

  async getReceipt(receiptId: string): Promise<TransactionReceipt> {
    const receipt = await this.receipts.findOne({ id: receiptId }).lean().exec();
    if (!receipt) throw new NotFoundException('Receipt not found');
    return receipt;
  }

  getUserReceipts(userId: string): Promise<TransactionReceipt[]> {
    return this.receipts.find({ userId }).sort({ timestamp: -1 }).lean().exec();
  }

  getReceiptWithBlockchainData(receiptId: string): Promise<ReceiptData> {
    return this.refreshWithEvidence(receiptId);
  }

  async exportReceipt(receiptId: string, format: 'json' | 'csv' | 'pdf' = 'json'): Promise<string> {
    if (!['json', 'csv', 'pdf'].includes(format)) throw new BadRequestException('Unsupported export format');
    const data = await this.getReceiptWithBlockchainData(receiptId);
    if (format === 'json') return JSON.stringify(data, null, 2);
    if (format === 'csv') {
      const r = data.receipt;
      const rows = [
        ['ID', 'Chain ID', 'Transaction Hash', 'Event Index', 'User ID', 'Market ID', 'Amount', 'Type', 'Status', 'Block Number', 'Gas Used', 'Gas Price (wei)', 'Transaction Fee (wei)', 'Confirmations', 'Timestamp'],
        [r.id, r.chainId, r.transactionHash, r.eventIndex, r.userId, r.marketId, r.amount, r.type, r.status, r.blockNumber ?? '-', r.gasUsed ?? '-', r.gasPrice ?? '-', data.blockchainData.transactionFee, data.blockchainData.confirmations, r.timestamp.toISOString()],
      ];
      return rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    }
    return `PDF Receipt for ${data.receipt.id}`;
  }

  async shareReceipt(receiptId: string): Promise<{ shareToken: string; expiresAt: Date }> {
    await this.getReceipt(receiptId);
    return {
      shareToken: Buffer.from(`${receiptId}:${Date.now()}`).toString('base64'),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    };
  }

  searchReceipts(userId: string, filters: SearchReceiptsDto): Promise<TransactionReceipt[]> {
    const start = filters.startDate ? new Date(filters.startDate) : undefined;
    const end = filters.endDate ? new Date(filters.endDate) : undefined;
    if (start && end && start > end) throw new BadRequestException('startDate must not follow endDate');
    return this.receipts.find({
      userId,
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(start || end ? { timestamp: { ...(start ? { $gte: start } : {}), ...(end ? { $lte: end } : {}) } } : {}),
    }).sort({ timestamp: -1 }).lean().exec();
  }
}

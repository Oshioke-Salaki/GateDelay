import { createHash, randomBytes } from 'crypto';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException, ConflictException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { BlockchainService } from '../blockchain/blockchain.service';
import { TransactionReceipt, ReceiptData } from './receipt.entity';
import { GenerateReceiptDto, SearchReceiptsDto } from './receipt.dto';

@Injectable()
export class ReceiptService {
  constructor(@InjectModel('ReceiptShare') private readonly shares: Model<any>) {}

  private receipts = new Map<string, TransactionReceipt>();
  private receiptsByUser = new Map<string, string[]>();

  generateReceipt(
    userId: string,
    transactionHash: string,
    marketId: string,
    amount: number,
    type: 'buy' | 'sell' | 'redeem',
  ): TransactionReceipt {
    const receipt: TransactionReceipt = {
      id: uuidv4(),
      transactionHash,
      userId,
      marketId,
      amount,
      type,
      status: 'pending',
      timestamp: new Date(),
    };

    this.receipts.set(receipt.id, receipt);

    if (!this.receiptsByUser.has(userId)) {
      this.receiptsByUser.set(userId, []);
    }
    this.receiptsByUser.get(userId)!.push(receipt.id);

    return receipt;
  }

  confirmReceipt(
    receiptId: string,
    blockNumber: number,
    blockHash: string,
    gasUsed: number,
    gasPrice: number,
  ): TransactionReceipt {
    const receipt = this.receipts.get(receiptId);
    if (!receipt) {
      throw new NotFoundException('Receipt not found');
    }

    receipt.status = 'confirmed';
    receipt.blockNumber = blockNumber;
    receipt.blockHash = blockHash;
    receipt.gasUsed = gasUsed;
    receipt.gasPrice = gasPrice;
    receipt.confirmedAt = new Date();

    return receipt;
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

  exportReceipt(
    receiptId: string,
    format: 'json' | 'csv' | 'pdf' = 'json',
  ): string | Buffer {
    const receiptData = this.getReceiptWithBlockchainData(receiptId);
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

    if (format !== 'pdf') throw new BadRequestException('Unsupported export format');
    const lines = ['GateDelay Transaction Receipt', ...Object.entries(receiptData.receipt)
      .map(([key, value]) => key + ': ' + (value instanceof Date ? value.toISOString() : String(value)))];
    const escape = (text: string) => text.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&');
    const content = 'BT /F1 10 Tf 40 800 Td 14 TL ' + lines.flatMap(line => {
      const chunks = line.match(/.{1,85}/g) || [''];
      return chunks.map(chunk => '(' + escape(chunk) + ') Tj T*');
    }).join(' ') + ' ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + '\nendstream',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(pdf));
      pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    });
    const xref = Buffer.byteLength(pdf);
    pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1)
      .map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    return Buffer.from(pdf);
  }

  async shareReceipt(receiptId: string, ownerId: string) {
    const receipt = this.getReceipt(receiptId);
    if (receipt.userId !== ownerId) throw new ForbiddenException();
    const shareToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.shares.create({ tokenHash: this.hashToken(shareToken), receiptId,
      ownerId, scope: 'receipt:read', receipt, expiresAt });
    return { shareToken, expiresAt };
  }

  private hashToken(token: string): string {
    if (!/^[a-f0-9]{64}$/.test(token)) throw new NotFoundException('Share not found');
    return createHash('sha256').update(token).digest('hex');
  }

  async getSharedReceipt(token: string) {
    const grant = await this.shares.findOne({ tokenHash: this.hashToken(token),
      scope: 'receipt:read', revokedAt: null, expiresAt: { $gt: new Date() } }).lean();
    if (!grant) throw new NotFoundException('Share not found');
    return grant.receipt;
  }

  async revokeShare(token: string, ownerId: string) {
    const result = await this.shares.updateOne({ tokenHash: this.hashToken(token), ownerId },
      { $set: { revokedAt: new Date() } });
    if (!result.matchedCount) throw new NotFoundException('Share not found');
    return { revoked: true };
  }

  searchReceipts(
    userId: string,
    filters: {
      type?: string;
      status?: string;
      startDate?: Date;
      endDate?: Date;
    },
  ): TransactionReceipt[] {
    let receipts = this.getUserReceipts(userId);

    if (filters.type) {
      receipts = receipts.filter((r) => r.type === filters.type);
    }
    if (filters.status) {
      receipts = receipts.filter((r) => r.status === filters.status);
    }
    if (filters.startDate) {
      receipts = receipts.filter((r) => r.timestamp >= filters.startDate!);
    }
    if (filters.endDate) {
      receipts = receipts.filter((r) => r.timestamp <= filters.endDate!);
    }

    return receipts;
  }
}

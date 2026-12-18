import { createHash, randomBytes } from 'crypto';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { TransactionReceipt, ReceiptData } from './receipt.entity';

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

  failReceipt(receiptId: string): TransactionReceipt {
    const receipt = this.receipts.get(receiptId);
    if (!receipt) {
      throw new NotFoundException('Receipt not found');
    }

    receipt.status = 'failed';
    return receipt;
  }

  getReceipt(receiptId: string): TransactionReceipt {
    const receipt = this.receipts.get(receiptId);
    if (!receipt) {
      throw new NotFoundException('Receipt not found');
    }
    return receipt;
  }

  getUserReceipts(userId: string): TransactionReceipt[] {
    const receiptIds = this.receiptsByUser.get(userId) || [];
    return receiptIds.map((id) => this.receipts.get(id)!).filter((r) => r);
  }

  getReceiptWithBlockchainData(receiptId: string): ReceiptData {
    const receipt = this.getReceipt(receiptId);

    const receiptData: ReceiptData = {
      receipt,
      blockchainData: {
        confirmations: receipt.status === 'confirmed' ? 12 : 0,
        gasUsed: receipt.gasUsed || 0,
        gasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : '0',
        transactionFee:
          receipt.gasUsed && receipt.gasPrice
            ? (receipt.gasUsed * receipt.gasPrice).toString()
            : '0',
      },
    };

    return receiptData;
  }

  exportReceipt(
    receiptId: string,
    format: 'json' | 'csv' | 'pdf' = 'json',
  ): string | Buffer {
    const receiptData = this.getReceiptWithBlockchainData(receiptId);

    if (format === 'json') {
      return JSON.stringify(receiptData, null, 2);
    }

    if (format === 'csv') {
      const headers = [
        'ID',
        'Transaction Hash',
        'User ID',
        'Market ID',
        'Amount',
        'Type',
        'Status',
        'Block Number',
        'Gas Used',
        'Timestamp',
      ];
      const values = [
        receiptData.receipt.id,
        receiptData.receipt.transactionHash,
        receiptData.receipt.userId,
        receiptData.receipt.marketId,
        receiptData.receipt.amount,
        receiptData.receipt.type,
        receiptData.receipt.status,
        receiptData.receipt.blockNumber || '-',
        receiptData.receipt.gasUsed || '-',
        receiptData.receipt.timestamp.toISOString(),
      ];
      return [headers, values]
        .map((row) => row.map((cell) => `"${cell}"`).join(','))
        .join('\n');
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

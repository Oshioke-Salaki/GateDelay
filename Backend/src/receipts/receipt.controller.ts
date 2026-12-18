import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Controller, Post, Get, Body, Param, Query, StreamableFile, UseGuards, Req } from '@nestjs/common';
import { ReceiptService } from './receipt.service';

@Controller('receipts')
export class ReceiptController {
  constructor(private readonly receiptService: ReceiptService) {}

  @Post('generate')
  generateReceipt(
    @Body()
    body: {
      userId: string;
      transactionHash: string;
      marketId: string;
      amount: number;
      type: 'buy' | 'sell' | 'redeem';
    },
  ) {
    return this.receiptService.generateReceipt(
      body.userId,
      body.transactionHash,
      body.marketId,
      body.amount,
      body.type,
    );
  }

  @Post('confirm/:receiptId')
  confirmReceipt(
    @Param('receiptId') receiptId: string,
    @Body()
    body: {
      blockNumber: number;
      blockHash: string;
      gasUsed: number;
      gasPrice: number;
    },
  ) {
    return this.receiptService.confirmReceipt(
      receiptId,
      body.blockNumber,
      body.blockHash,
      body.gasUsed,
      body.gasPrice,
    );
  }

  @Post('fail/:receiptId')
  failReceipt(@Param('receiptId') receiptId: string) {
    return this.receiptService.failReceipt(receiptId);
  }

  @Get(':receiptId')
  getReceipt(@Param('receiptId') receiptId: string) {
    return this.receiptService.getReceipt(receiptId);
  }

  @Get('user/:userId')
  getUserReceipts(@Param('userId') userId: string) {
    return this.receiptService.getUserReceipts(userId);
  }

  @Get(':receiptId/blockchain-data')
  getReceiptWithBlockchainData(@Param('receiptId') receiptId: string) {
    return this.receiptService.getReceiptWithBlockchainData(receiptId);
  }

  @Get(':receiptId/export')
  exportReceipt(
    @Param('receiptId') receiptId: string,
    @Query('format') format: 'json' | 'csv' | 'pdf' = 'json',
  ) {
    const content = this.receiptService.exportReceipt(receiptId, format);
    const types = { json: 'application/json', csv: 'text/csv; charset=utf-8', pdf: 'application/pdf' };
    return new StreamableFile(Buffer.isBuffer(content) ? content : Buffer.from(content), {
      type: types[format],
      disposition: 'attachment; filename="receipt.' + format + '"',
    });
  }

  @Post(':receiptId/share')
  @UseGuards(JwtAuthGuard)
  shareReceipt(@Param('receiptId') receiptId: string, @Req() req: { user: { id: string } }) {
    return this.receiptService.shareReceipt(receiptId, req.user.id);
  }

  @Get('shared/:token')
  getSharedReceipt(@Param('token') token: string) {
    return this.receiptService.getSharedReceipt(token);
  }

  @Post('shared/:token/revoke')
  @UseGuards(JwtAuthGuard)
  revokeShare(@Param('token') token: string, @Req() req: { user: { id: string } }) {
    return this.receiptService.revokeShare(token, req.user.id);
  }

  @Get('search/:userId')
  searchReceipts(
    @Param('userId') userId: string,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.receiptService.searchReceipts(userId, {
      type,
      status,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
    });
  }
}

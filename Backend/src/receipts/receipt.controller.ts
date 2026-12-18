import { Controller, Post, Get, Body, Param, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { ReceiptService } from './receipt.service';
import { ExportReceiptDto, GenerateReceiptDto, ReceiptIdDto, ReceiptUserDto, RefreshReceiptDto, SearchReceiptsDto } from './receipt.dto';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ReceiptAccessGuard } from './receipt-access.guard';

@Controller('receipts')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
@UseGuards(JwtAuthGuard, ReceiptAccessGuard)
export class ReceiptController {
  constructor(private readonly receiptService: ReceiptService) {}

  @Post('generate')
  generateReceipt(@Body() body: GenerateReceiptDto) {
    return this.receiptService.generateReceipt(body);
  }

  @Post('confirm/:receiptId')
  confirmReceipt(@Param() params: ReceiptIdDto, @Body() _body: RefreshReceiptDto) {
    return this.receiptService.refreshReceipt(params.receiptId);
  }

  @Post('fail/:receiptId')
  failReceipt(@Param() params: ReceiptIdDto, @Body() _body: RefreshReceiptDto) {
    return this.receiptService.refreshReceipt(params.receiptId);
  }

  @Get(':receiptId')
  getReceipt(@Param() params: ReceiptIdDto) {
    return this.receiptService.getReceipt(params.receiptId);
  }

  @Get('user/:userId')
  getUserReceipts(@Param() params: ReceiptUserDto) {
    return this.receiptService.getUserReceipts(params.userId);
  }

  @Get(':receiptId/blockchain-data')
  getReceiptWithBlockchainData(@Param() params: ReceiptIdDto) {
    return this.receiptService.getReceiptWithBlockchainData(params.receiptId);
  }

  @Get(':receiptId/export')
  exportReceipt(@Param() params: ReceiptIdDto, @Query() query: ExportReceiptDto) {
    return this.receiptService.exportReceipt(params.receiptId, query.format);
  }

  @Post(':receiptId/share')
  shareReceipt(@Param() params: ReceiptIdDto) {
    return this.receiptService.shareReceipt(params.receiptId);
  }

  @Get('search/:userId')
  searchReceipts(@Param() params: ReceiptUserDto, @Query() query: SearchReceiptsDto) {
    return this.receiptService.searchReceipts(params.userId, query);
  }
}


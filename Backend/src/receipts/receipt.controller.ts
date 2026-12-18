import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  StreamableFile,
  UseGuards,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ReceiptService } from './receipt.service';
import {
  ExportReceiptDto,
  GenerateReceiptDto,
  ReceiptIdDto,
  ReceiptUserDto,
  RefreshReceiptDto,
  SearchReceiptsDto,
} from './receipt.dto';

import { ReceiptAccessGuard } from './receipt-access.guard';

@Controller('receipts')
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
@UseGuards(JwtAuthGuard, ReceiptAccessGuard)
export class ReceiptController {
  constructor(private readonly receiptService: ReceiptService) {}

  @Post('generate')
  generateReceipt(@Body() body: GenerateReceiptDto) {
    return this.receiptService.generateReceipt(body);
  }

  @Post('confirm/:receiptId')
  confirmReceipt(
    @Param() params: ReceiptIdDto,
    @Body() _body: RefreshReceiptDto,
  ) {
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
  async exportReceipt(
    @Param('receiptId') receiptId: string,
    @Query('format') format: 'json' | 'csv' | 'pdf' = 'json',
  ) {
    const content = await this.receiptService.exportReceipt(receiptId, format);
    const types = {
      json: 'application/json',
      csv: 'text/csv; charset=utf-8',
      pdf: 'application/pdf',
    };
    return new StreamableFile(
      Buffer.isBuffer(content) ? content : Buffer.from(content),
      {
        type: types[format],
        disposition: 'attachment; filename="receipt.' + format + '"',
      },
    );
  }

  @Post(':receiptId/share')
  @UseGuards(JwtAuthGuard)
  shareReceipt(
    @Param('receiptId') receiptId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.receiptService.shareReceipt(receiptId, req.user.id);
  }

  @Get('shared/:token')
  getSharedReceipt(@Param('token') token: string) {
    return this.receiptService.getSharedReceipt(token);
  }

  @Post('shared/:token/revoke')
  @UseGuards(JwtAuthGuard)
  revokeShare(
    @Param('token') token: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.receiptService.revokeShare(token, req.user.id);
  }

  @Get('search/:userId')
  searchReceipts(
    @Param() params: ReceiptUserDto,
    @Query() query: SearchReceiptsDto,
  ) {
    return this.receiptService.searchReceipts(params.userId, query);
  }
}

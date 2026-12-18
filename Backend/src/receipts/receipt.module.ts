import { ReceiptAccessGuard } from './receipt-access.guard';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BlockchainModule } from '../blockchain/blockchain.module';
import { ReceiptService } from './receipt.service';
import { ReceiptController } from './receipt.controller';
import { ReceiptSchema } from './receipt.entity';

@Module({
  imports: [BlockchainModule, MongooseModule.forFeature([{ name: 'Receipt', schema: ReceiptSchema }])],
  controllers: [ReceiptController],
  providers: [ReceiptService, ReceiptAccessGuard],
  exports: [ReceiptService],
})
export class ReceiptsModule {}


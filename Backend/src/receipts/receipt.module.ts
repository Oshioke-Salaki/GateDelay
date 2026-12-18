import { MongooseModule } from '@nestjs/mongoose';
import { ReceiptShareSchema } from './receipt-share.schema';
import { Module } from '@nestjs/common';
import { ReceiptService } from './receipt.service';
import { ReceiptController } from './receipt.controller';

@Module({
  imports: [MongooseModule.forFeature([{ name: 'ReceiptShare', schema: ReceiptShareSchema }])],
  controllers: [ReceiptController],
  providers: [ReceiptService],
  exports: [ReceiptService],
})
export class ReceiptsModule {}

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ReceiptService } from './receipt.service';

@Injectable()
export class ReceiptAccessGuard implements CanActivate {
  constructor(private readonly receipts: ReceiptService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const userId = request.user?.userId;
    if (!userId) throw new ForbiddenException('Authenticated account required');
    const { receiptId, userId: requestedUser } = request.params;
    if (requestedUser && requestedUser !== userId) {
      throw new ForbiddenException('Receipt account mismatch');
    }
    if (
      receiptId &&
      (await this.receipts.getReceipt(receiptId)).userId !== userId
    ) {
      throw new ForbiddenException('Receipt belongs to another account');
    }
    // Account identity is always supplied by authentication.
    if (request.body) request.body.userId = userId;
    return true;
  }
}

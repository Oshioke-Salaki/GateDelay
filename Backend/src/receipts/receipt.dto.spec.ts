import { ValidationPipe } from '@nestjs/common';
import {
  ExportReceiptDto,
  GenerateReceiptDto,
  ReceiptIdDto,
  RefreshReceiptDto,
  SearchReceiptsDto,
} from './receipt.dto';

describe('Receipt request validation', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const validate = (value: unknown, metatype: any) =>
    pipe.transform(value, { type: 'body', metatype });
  const valid = {
    userId: 'user',
    marketId: 'market',
    amount: 1,
    type: 'buy',
    chainId: 5000,
    transactionHash: `0x${'a'.repeat(64)}`,
  };

  it('accepts a concrete generation request', async () => {
    await expect(validate(valid, GenerateReceiptDto)).resolves.toBeInstanceOf(
      GenerateReceiptDto,
    );
  });

  it.each([
    { transactionHash: 'invalid' },
    { amount: -1 },
    { amount: '1' },
    { type: 'transfer' },
    { userId: '' },
    { chainId: 0 },
    { eventIndex: -1 },
    { status: 'confirmed' },
  ])('rejects invalid generation fields: %j', async (change) => {
    await expect(
      validate({ ...valid, ...change }, GenerateReceiptDto),
    ).rejects.toThrow();
  });

  it('rejects caller-supplied confirmation and failure fields', async () => {
    await expect(
      validate({ blockNumber: 10, status: 'failed' }, RefreshReceiptDto),
    ).rejects.toThrow();
  });

  it('validates identifiers, export formats and search filters', async () => {
    await expect(
      validate({ receiptId: 'bad' }, ReceiptIdDto),
    ).rejects.toThrow();
    await expect(
      validate({ format: 'xml' }, ExportReceiptDto),
    ).rejects.toThrow();
    await expect(
      validate({ status: 'other', startDate: 'bad' }, SearchReceiptsDto),
    ).rejects.toThrow();
    expect(await validate({}, ExportReceiptDto)).toEqual({ format: 'json' });
  });
});

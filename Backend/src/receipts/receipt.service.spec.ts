import { ReceiptService } from './receipt.service';
import { ReceiptSchema } from './receipt.entity';

const hash = `0x${'a'.repeat(64)}`;
const blockHash = `0x${'b'.repeat(64)}`;

describe('Receipt evidence and persistence', () => {
  function setup() {
    const receipt = {
      id: 'receipt',
      chainId: 5000,
      transactionHash: hash,
      eventIndex: -1,
      userId: 'user',
      marketId: 'market',
      amount: 1,
      type: 'buy',
      status: 'pending',
      timestamp: new Date(),
    };
    const evidence = {
      hash,
      blockHash,
      blockNumber: 10,
      status: 1,
      gasUsed: BigInt('9007199254740993'),
      gasPrice: BigInt('123456789012345678'),
      logs: [],
    };
    const provider = {
      getNetwork: jest.fn().mockResolvedValue({ chainId: BigInt(5000) }),
      getTransactionReceipt: jest.fn().mockResolvedValue(evidence),
      getBlock: jest
        .fn()
        .mockResolvedValue({ hash: blockHash, timestamp: 100 }),
      getBlockNumber: jest.fn().mockResolvedValue(14),
    };
    const model = {
      findOne: jest
        .fn()
        .mockReturnValue({ lean: () => ({ exec: async () => receipt }) }),
      findOneAndUpdate: jest.fn().mockImplementation((_query, update) => ({
        lean: () => ({ exec: async () => ({ ...receipt, ...update.$set }) }),
      })),
      create: jest.fn(),
      createIndexes: jest.fn(),
    };
    const service = new ReceiptService(
      model as any,
      {} as any,
      { getProvider: () => provider } as any,
    );
    return { service, model, provider, receipt, evidence };
  }

  it('uses exact integer fee units and the actual head', async () => {
    const { service, evidence } = setup();
    const result = await service.getReceiptWithBlockchainData('receipt');
    expect(result.blockchainData.confirmations).toBe(5);
    expect(result.blockchainData.transactionFee).toBe(
      (evidence.gasUsed * evidence.gasPrice).toString(),
    );
    expect(result.receipt.status).toBe('confirmed');
  });

  it('does not mark an unmined transaction as failed', async () => {
    const { service, provider } = setup();
    provider.getTransactionReceipt.mockResolvedValue(null);
    expect((await service.refreshReceipt('receipt')).status).toBe('pending');
  });

  it('derives failure from a reverted transaction', async () => {
    const { service, evidence } = setup();
    evidence.status = 0;
    expect((await service.refreshReceipt('receipt')).status).toBe('failed');
  });

  it('rejects evidence on another chain without writing', async () => {
    const { service, provider, model } = setup();
    provider.getNetwork.mockResolvedValue({ chainId: BigInt(1) });
    await expect(service.refreshReceipt('receipt')).rejects.toThrow('chain');
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects a noncanonical block without writing', async () => {
    const { service, provider, model } = setup();
    provider.getBlock.mockResolvedValue({ hash: 'different', timestamp: 100 });
    await expect(service.refreshReceipt('receipt')).rejects.toThrow(
      'inconsistent',
    );
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('does not turn provider errors into failure evidence', async () => {
    const { service, provider, model } = setup();
    provider.getTransactionReceipt.mockRejectedValue(new Error('offline'));
    await expect(service.refreshReceipt('receipt')).rejects.toThrow('offline');
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('returns an identical concurrent duplicate and rejects conflicting metadata', async () => {
    const { service, model, receipt } = setup();
    model.create.mockRejectedValue({ code: 11000 });
    const dto = { ...receipt, type: 'buy' as const };
    expect(await service.generateReceipt(dto)).toEqual(receipt);
    await expect(
      service.generateReceipt({ ...dto, amount: 2 }),
    ).rejects.toThrow('already exists');
  });

  it('defines a database-enforced transaction/event identity and builds indexes', async () => {
    expect(ReceiptSchema.indexes()).toContainEqual([
      { chainId: 1, transactionHash: 1, eventIndex: 1 },
      expect.objectContaining({ unique: true }),
    ]);
    const { service, model } = setup();
    await service.onModuleInit();
    expect(model.createIndexes).toHaveBeenCalled();
  });
});

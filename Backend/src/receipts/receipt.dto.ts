import {
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class GenerateReceiptDto {
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  userId: string;

  @Matches(/^0x[0-9a-fA-F]{64}$/)
  transactionHash: string;

  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  marketId: string;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  @Max(Number.MAX_SAFE_INTEGER)
  amount: number;

  @IsIn(['buy', 'sell', 'redeem'])
  type: 'buy' | 'sell' | 'redeem';

  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  chainId: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  eventIndex?: number;
}

export class ReceiptIdDto {
  @IsUUID('4')
  receiptId: string;
}

export class ReceiptUserDto {
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  userId: string;
}

// Any supplied confirmation or failure metadata is rejected by the validation pipe.
export class RefreshReceiptDto {}

export class ExportReceiptDto {
  @IsOptional()
  @IsIn(['json', 'csv', 'pdf'])
  format: 'json' | 'csv' | 'pdf' = 'json';
}

export class SearchReceiptsDto {
  @IsOptional()
  @IsIn(['buy', 'sell', 'redeem'])
  type?: 'buy' | 'sell' | 'redeem';

  @IsOptional()
  @IsIn(['pending', 'confirmed', 'failed'])
  status?: 'pending' | 'confirmed' | 'failed';

  @IsOptional()
  @IsDateString()
  @MaxLength(40)
  startDate?: string;

  @IsOptional()
  @IsDateString()
  @MaxLength(40)
  endDate?: string;
}

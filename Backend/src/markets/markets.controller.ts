import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import {
  ApiParam,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { MarketResolverService } from './market-resolver.service';
import { ListMarketsQueryDto } from './dto/list-markets.dto';
import { CacheService } from '../cache/cache.service';
import { CacheKeys, CacheTtl } from '../cache/cache-refresh.policy';
import { BlockchainService } from '../blockchain/blockchain.service';
import { MarketQuoteQueryDto } from './dto/market-quote.dto';
import {
  ARCHIVE_OUTCOMES,
  ArchiveQueryDto,
  DEFAULT_ARCHIVE_PAGE_SIZE,
  MAX_ARCHIVE_PAGE_SIZE,
} from './dto/archive-query.dto';
import { MarketMakerQuoteService } from './market-maker-quote.service';
import { MarketMakerMetricsService } from './market-maker-metrics.service';

const normalizeArchiveOutcome = (
  value?: string,
): 'yes' | 'no' | 'cancelled' => {
  if (!value) return 'cancelled';
  const normalized = value.toLowerCase();
  if (normalized === 'yes') return 'yes';
  if (normalized === 'no') return 'no';
  return 'cancelled';
};

@ApiTags('markets')
@Controller('markets')
export class MarketsController {
  constructor(
    private readonly marketResolver: MarketResolverService,
    private readonly cache: CacheService,
    private readonly blockchain: BlockchainService,
    private readonly marketMakerQuote: MarketMakerQuoteService,
    private readonly marketMakerMetrics: MarketMakerMetricsService,
  ) {}

  /**
   * GET /markets — paginated market list.
   *
   * `page` / `limit` come in through `ListMarketsQueryDto`; the persisted
   * catalog is paginated with the standard `meta` block so markets, trades,
   * audit logs and notifications page identically (#916).
   *
   * Pages are cached briefly and evicted on `market.updated` /
   * `market.resolved` (see cache-refresh.policy.ts).
   */
  @Get()
  async list(@Query() query: ListMarketsQueryDto) {
    const { meta } = await this.marketResolver.getMarketsPage(query);
    return this.cache.getOrSet(
      CacheKeys.marketsList(meta.page, meta.limit),
      () => this.buildPage(query),
      CacheTtl.marketsList,
    );
  }

  @Get('archive')
  @ApiOperation({
    summary: 'List archived markets',
    description:
      'Returns resolved or cancelled markets in the archive format consumed by the frontend archive page.',
  })
  @ApiQuery({ name: 'category', required: false, type: String })
  @ApiQuery({
    name: 'outcome',
    required: false,
    type: String,
    enum: [...ARCHIVE_OUTCOMES],
  })
  @ApiQuery({
    name: 'from',
    required: false,
    type: String,
    description: 'ISO 8601 date, inclusive',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    type: String,
    description: 'ISO 8601 date, inclusive, not earlier than from',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: `1-${MAX_ARCHIVE_PAGE_SIZE}`,
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: '>= 1',
  })
  @ApiResponse({ status: 200, description: 'Archived market list' })
  @ApiResponse({
    status: 400,
    description: 'Invalid pagination, outcome or date range',
  })
  async getArchive(@Query() query: ArchiveQueryDto = {}) {
    // Values are validated and normalised by ArchiveQueryDto (#1357).
    const { category, outcome } = query;
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_ARCHIVE_PAGE_SIZE;
    const fromMs = query.from ? Date.parse(query.from) : undefined;
    const toMs = query.to ? Date.parse(query.to) : undefined;

    const markets = await this.marketResolver.getAllMarkets();
    const archived = markets
      .filter((market) => !!market)
      .filter(
        (market) =>
          market.status === 'resolved' || market.status === 'cancelled',
      )
      .filter((market) => {
        if (category && (market.categoryId ?? '').toLowerCase() !== category)
          return false;
        if (outcome === 'cancelled') {
          if (market.status !== 'cancelled') return false;
        } else if (market.status !== 'resolved') {
          return false;
        }
        if (outcome && outcome !== 'cancelled') {
          const outcomeValue = market.outcome?.toString().toLowerCase();
          if (outcomeValue !== outcome) return false;
        }
        const resolutionTimestamp =
          market.resolvedAt?.getTime() ?? market.deadline.getTime();
        if (fromMs !== undefined && resolutionTimestamp < fromMs) return false;
        if (toMs !== undefined && resolutionTimestamp > toMs) return false;
        return true;
      })
      .map((market) => ({
        id: market.id,
        title: market.title || market.id,
        description: market.title || 'Archived market',
        category: market.categoryId || 'general',
        resolvedOutcome:
          market.status === 'cancelled'
            ? 'cancelled'
            : normalizeArchiveOutcome(market.outcome?.toString()),
        resolutionDate: (market.resolvedAt ?? market.deadline).toISOString(),
        volume: Number(
          (market.totalYesStake ?? 0n) + (market.totalNoStake ?? 0n),
        ),
        participants: 0,
        createdAt: new Date(market.deadline).toISOString(),
        endDate: new Date(market.deadline).toISOString(),
        finalPrice: 0,
      }))
      .sort(
        (left, right) =>
          new Date(left.resolutionDate).getTime() -
          new Date(right.resolutionDate).getTime(),
      );

    const total = archived.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const pageIndex = Math.min(page, totalPages);
    const start = (pageIndex - 1) * limit;
    const data = archived.slice(start, start + limit);

    return {
      success: true,
      data,
      meta: {
        page: pageIndex,
        limit,
        total,
        totalPages,
      },
    };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a market by ID',
    description:
      'Returns market metadata, MarketMaker deployment identity, YES/NO stake totals, and lifecycle state.',
  })
  @ApiParam({ name: 'id', description: 'Market identifier' })
  @ApiResponse({ status: 200, description: 'Market detail' })
  @ApiResponse({ status: 404, description: 'Market not found' })
  async getById(@Param('id') id: string) {
    const market = await this.marketResolver.getMarket(id);
    if (!market) {
      throw new NotFoundException(`Market ${id} not found`);
    }

    const deployment = market.marketAddress
      ? undefined
      : this.blockchain.getDeployedContract('MarketMaker');

    return {
      success: true,
      data: {
        id: market.id,
        metadata: {
          title: market.title,
          description: market.description ?? null,
          categoryId: market.categoryId ?? null,
          deadline: market.deadline.toISOString(),
          resolutionCriteria: market.resolutionCriteria ?? null,
        },
        deployment: {
          marketId: market.id,
          contractName: market.marketAddress
            ? 'PredictionMarket'
            : 'MarketMaker',
          contractAddress: market.marketAddress ?? deployment?.address ?? null,
          factoryAddress: market.factoryAddress ?? null,
          creator: market.creator ?? null,
          collateralToken: market.collateralToken ?? null,
          chainId: market.chainId ?? deployment?.chainId ?? null,
          abiVersion: deployment?.abiVersion ?? null,
          factoryAbiVersion: market.factoryAbiVersion ?? null,
        },
        outcomes: {
          yes: { totalStake: market.totalYesStake.toString() },
          no: { totalStake: market.totalNoStake.toString() },
          result: market.outcome ?? null,
        },
        lifecycle: {
          status: market.status,
          resolvedAt: market.resolvedAt?.toISOString() ?? null,
        },
      },
    };
  }

  @Get(':id/quote')
  @ApiOperation({
    summary: 'Get a read-only MarketMaker quote',
    description:
      'Reads a buy cost or sell proceeds quote from MarketMaker at a pinned block. Shares and quote amounts are returned as integer base units; this endpoint does not execute trades.',
  })
  @ApiParam({ name: 'id', description: 'Market catalog identifier' })
  @ApiQuery({ name: 'side', required: true, enum: ['buy', 'sell'] })
  @ApiQuery({
    name: 'outcome',
    required: true,
    type: Number,
    description: 'Zero-based outcome index',
  })
  @ApiQuery({
    name: 'shares',
    required: true,
    type: String,
    description: 'Positive integer share amount in contract base units',
  })
  @ApiResponse({ status: 200, description: 'MarketMaker quote and identity' })
  @ApiResponse({ status: 404, description: 'Market is not canonically linked' })
  async getQuote(@Param('id') id: string, @Query() query: MarketQuoteQueryDto) {
    const market = await this.marketResolver.getMarket(id);
    if (!market) {
      throw new NotFoundException(`Market ${id} not found`);
    }
    return this.marketMakerQuote.quote(market, query);
  }

  private async buildPage(query: ListMarketsQueryDto) {
    const { markets, meta } = await this.marketResolver.getMarketsPage(query);
    const marketMetrics = await this.marketMakerMetrics.getMetrics(markets);

    const data = markets.map((m, index) => {
      const metrics = marketMetrics[index];
      return {
        id: m.id,
        name: m.title,
        asset:
          m.title && m.title.includes('-') ? m.title.split('-')[0] : m.title,
        prices: {
          yes: metrics.yesPrice,
          no: metrics.noPrice,
        },
        yesPrice: metrics.yesPrice,
        noPrice: metrics.noPrice,
        tradingVolume: metrics.tradingVolume,
        tradingVolumeWindow: metrics.tradingVolumeWindow,
        tradingVolumeBaseUnits: metrics.tradingVolumeBaseUnits,
        volume: metrics.tradingVolume,
        availableLiquidity: metrics.availableLiquidity,
        availableLiquidityBaseUnits: metrics.availableLiquidityBaseUnits,
        liquidity: metrics.availableLiquidity,
        fees: metrics.fees,
        feePercent: metrics.feePercent,
        metricSources: metrics.sources,
      };
    });

    return { success: true, data, meta };
  }
}

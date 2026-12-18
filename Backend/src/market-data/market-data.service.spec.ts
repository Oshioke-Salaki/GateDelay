import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';
import { CacheService } from '../cache/cache.service';
import { MarketDataService } from './market-data.service';

describe('MarketDataService', () => {
  const createService = (baseUrl = 'https://api.aviationstack.com/v1') => {
    const httpService = {
      get: jest.fn().mockReturnValue(of({ data: { data: [] } })),
    };
    const configService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'AVIATION_STACK_BASE_URL') return baseUrl;
        if (key === 'AVIATION_STACK_API_KEY') return 'test-key';
        return defaultValue;
      }),
    };
    const cache = {
      getOrSet: jest.fn((_key: string, factory: () => unknown) => factory()),
    };

    return {
      service: new MarketDataService(
        httpService as unknown as HttpService,
        configService as unknown as ConfigService,
        cache as unknown as CacheService,
      ),
      httpService,
    };
  };

  it('uses the verified HTTPS endpoint for requests', async () => {
    const { service, httpService } = createService();

    await service.getFlightByIata('AA100');

    expect(httpService.get).toHaveBeenCalledWith(
      'https://api.aviationstack.com/v1/flights',
      expect.objectContaining({
        maxRedirects: 0,
        httpsAgent: expect.objectContaining({
          options: expect.objectContaining({ rejectUnauthorized: true }),
        }),
      }),
    );
  });

  it('fails clearly when configured with an insecure endpoint', () => {
    expect(() => createService('http://api.aviationstack.com/v1')).toThrow(
      'AVIATION_STACK_BASE_URL must be a valid HTTPS URL',
    );
  });
});

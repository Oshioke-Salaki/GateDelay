import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { PasswordReset } from './entities/password-reset.entity';
import * as nodemailer from 'nodemailer';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

jest.mock('uuid', () => ({
  v4: jest.fn(() => randomUUID()),
}));

describe('AuthService abuse paths', () => {
  let service: AuthService;
  let jwtService: { sign: jest.Mock; verify: jest.Mock };
  let configService: { get: jest.Mock };
  let sendMail: jest.Mock;
  let tokenNonce: number;

  const validPassword = 'StrongPass1';

  beforeEach(() => {
    jest.useFakeTimers();
    tokenNonce = 0;
    const payloads = new Map<string, unknown>();
    jwtService = {
      sign: jest.fn((payload, options) => {
        const token = options?.secret
          ? `refresh-${payload.sub}-${++tokenNonce}`
          : `access-${payload.sub}-${++tokenNonce}`;
        payloads.set(token, payload);
        return token;
      }),
      verify: jest.fn((token) => {
        if (!payloads.has(token)) throw new Error('Invalid token');
        return payloads.get(token);
      }),
    };
    configService = {
      get: jest.fn((key: string, fallback?: string) => {
        const values: Record<string, string> = {
          JWT_REFRESH_SECRET: 'test-refresh-secret',
          JWT_REFRESH_EXPIRES_IN: '7d',
          FRONTEND_URL: 'http://localhost:3001',
          SMTP_HOST: 'smtp.test',
          SMTP_PORT: '587',
          SMTP_USER: 'smtp-user',
          SMTP_PASS: 'smtp-pass',
          EMAIL_FROM: 'noreply@test.invalid',
          GOOGLE_OAUTH_CLIENT_ID:
            'test-google-client-id.apps.googleusercontent.com',
          SOCIAL_LOGIN_PROVIDERS: 'google,twitter',
        };
        return values[key] ?? fallback;
      }),
    };
    sendMail = jest.fn().mockResolvedValue(undefined);
    (nodemailer.createTransport as jest.Mock).mockReturnValue({ sendMail });
    service = new AuthService(
      jwtService as unknown as JwtService,
      configService as unknown as ConfigService,
    );
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('rotates one device session without invalidating another device', async () => {
    const first = await service.register({
      email: 'user@example.com',
      password: validPassword,
    });
    const second = await service.login({
      email: 'user@example.com',
      password: validPassword,
    });
    const rotated = await service.refreshTokens(first.refreshToken);
    expect(rotated.sessionId).toBe(first.sessionId);
    await expect(
      service.refreshTokens(second.refreshToken),
    ).resolves.toMatchObject({
      sessionId: second.sessionId,
    });
    const sessions = await service.getUserSessions(first.user.id);
    expect(sessions).toHaveLength(2);
    expect(sessions.every((session) => !('refreshToken' in session))).toBe(
      true,
    );
  });

  it('logs out a selected session while keeping other sessions active', async () => {
    const first = await service.register({
      email: 'user@example.com',
      password: validPassword,
    });
    const second = await service.login({
      email: 'user@example.com',
      password: validPassword,
    });
    await service.logout(first.user.id, first.sessionId);
    await expect(
      service.refreshTokens(first.refreshToken),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      service.refreshTokens(second.refreshToken),
    ).resolves.toMatchObject({ sessionId: second.sessionId });
  });

  it('rejects duplicate registration instead of replacing the account', async () => {
    await service.register({
      email: 'user@example.com',
      password: validPassword,
    });

    await expect(
      service.register({
        email: 'user@example.com',
        password: 'AnotherPass2',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('normalizes email identity across registration, login, and password reset', async () => {
    const registration = await service.register({
      email: '  User@Example.COM  ',
      password: validPassword,
    });

    expect(registration.user.email).toBe('user@example.com');
    await expect(
      service.register({
        email: 'user@example.com',
        password: 'AnotherPass2',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.login({ email: ' USER@example.com ', password: validPassword }),
    ).resolves.toMatchObject({ user: { email: 'user@example.com' } });

    await service.forgotPassword({ email: ' USER@EXAMPLE.COM ' });
    const resetOutbox = (service as any).resetOutbox as Map<string, any>;
    expect([...resetOutbox.values()][0].email).toBe('user@example.com');
  });

  it('uses the same invalid-credentials failure for unknown users and bad passwords', async () => {
    await expect(
      service.login({ email: 'missing@example.com', password: validPassword }),
    ).rejects.toThrow('Invalid credentials');

    await service.register({
      email: 'user@example.com',
      password: validPassword,
    });

    await expect(
      service.login({ email: 'user@example.com', password: 'WrongPass2' }),
    ).rejects.toThrow('Invalid credentials');
  });

  it('rejects reset-token reuse after a successful password reset', async () => {
    await service.register({
      email: 'user@example.com',
      password: validPassword,
    });
    const resetToken = 'test-reset-token';
    (uuidv4 as jest.Mock)
      .mockReturnValueOnce('reset-record')
      .mockReturnValueOnce(resetToken);
    await service.forgotPassword({ email: 'user@example.com' });

    await expect(
      service.resetPassword({ token: resetToken, password: 'NewPass2' }),
    ).resolves.toEqual({ message: 'Password reset successfully' });
    await expect(
      service.resetPassword({ token: resetToken, password: 'ThirdPass3' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects expired reset tokens', async () => {
    await service.register({
      email: 'user@example.com',
      password: validPassword,
    });
    const resetToken = 'test-expired-reset-token';
    (uuidv4 as jest.Mock)
      .mockReturnValueOnce('expired-reset-record')
      .mockReturnValueOnce(resetToken);
    await service.forgotPassword({ email: 'user@example.com' });
    const resets = (
      service as unknown as { passwordResets: Map<string, PasswordReset> }
    ).passwordResets;
    const reset = [...resets.values()][0];
    reset.expiresAt = new Date(Date.now() - 1);

    await expect(
      service.resetPassword({ token: resetToken, password: 'NewPass2' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects refresh-token replay after rotation and logout', async () => {
    const tokens = await service.register({
      email: 'user@example.com',
      password: validPassword,
    });

    const rotated = await service.refreshTokens(tokens.refreshToken);
    await expect(
      service.refreshTokens(tokens.refreshToken),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const userId = rotated.user.id;
    await service.logout(userId);
    await expect(
      service.refreshTokens(rotated.refreshToken),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not link Google to a password account by matching email', async () => {
    await service.register({
      email: 'pilot@gatedelay.com',
      password: validPassword,
    });
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        iss: 'https://accounts.google.com',
        aud: 'test-google-client-id.apps.googleusercontent.com',
        sub: 'google-sub-1',
        email: 'pilot@gatedelay.com',
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
        name: 'Pilot',
      }),
    });

    await expect(
      service.socialLogin({
        provider: 'google',
        accessToken: 'google-token',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    global.fetch = originalFetch;
  });

  it('allows explicitly password-authenticated Google linking', async () => {
    const registration = await service.register({
      email: 'pilot@gatedelay.com',
      password: validPassword,
    });
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        iss: 'https://accounts.google.com',
        aud: 'test-google-client-id.apps.googleusercontent.com',
        sub: 'google-sub-link',
        email: 'pilot@gatedelay.com',
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
        name: 'Pilot',
      }),
    });

    await expect(
      service.linkGoogleAccount(
        registration.user.id,
        'google-token',
        validPassword,
      ),
    ).resolves.toEqual({ message: 'Social account linked successfully' });
    global.fetch = originalFetch;
  });

  it('bounds replay history and cleans it only after refresh expiry and grace', async () => {
    const tokens = await service.register({
      email: 'replay@gatedelay.com',
      password: validPassword,
    });
    await service.refreshTokens(tokens.refreshToken);

    expect(
      service.cleanupUsedRefreshTokenHistory(new Date(Date.now() + 1000)),
    ).toBe(0);
    expect(
      service.cleanupUsedRefreshTokenHistory(
        new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
      ),
    ).toBe(1);
  });

  it('allows only one concurrent password-reset completion', async () => {
    await service.register({
      email: 'reset@gatedelay.com',
      password: validPassword,
    });
    (uuidv4 as jest.Mock)
      .mockReturnValueOnce('concurrent-reset-record')
      .mockReturnValueOnce('concurrent-reset-token');
    await service.forgotPassword({ email: 'reset@gatedelay.com' });

    const results = await Promise.allSettled([
      service.resetPassword({
        token: 'concurrent-reset-token',
        password: 'FirstPass2',
      }),
      service.resetPassword({
        token: 'concurrent-reset-token',
        password: 'SecondPass3',
      }),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
  });

  it('creates reset and outbox records together and delivers only once', async () => {
    await service.register({
      email: 'delivery@gatedelay.com',
      password: validPassword,
    });
    await service.forgotPassword({ email: 'delivery@gatedelay.com' });

    await (service as any).processResetOutbox();
    await (service as any).processResetOutbox();

    expect(sendMail).toHaveBeenCalledTimes(1);
    const outbox = (service as any).resetOutbox as Map<string, any>;
    expect([...outbox.values()][0].status).toBe('completed');
  });

  it('prevents overlapping outbox runs from delivering the same message twice', async () => {
    await service.register({
      email: 'overlap@gatedelay.com',
      password: validPassword,
    });
    await service.forgotPassword({ email: 'overlap@gatedelay.com' });

    let resolveSend: (() => void) | undefined;
    sendMail.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );

    const first = (service as any).processResetOutbox();
    const second = (service as any).processResetOutbox();
    resolveSend?.();
    await Promise.all([first, second]);

    expect(sendMail).toHaveBeenCalledTimes(1);
    const outbox = (service as any).resetOutbox as Map<string, any>;
    expect([...outbox.values()][0].status).toBe('completed');
    expect([...outbox.values()][0].processingOwner).toBeUndefined();
  });

  it('skips entries leased by another worker and reclaims only expired leases', async () => {
    await service.register({
      email: 'lease@gatedelay.com',
      password: validPassword,
    });
    await service.forgotPassword({ email: 'lease@gatedelay.com' });
    const outbox = (service as any).resetOutbox as Map<string, any>;
    const entry = [...outbox.values()][0];

    entry.status = 'processing';
    entry.processingOwner = 'other-worker';
    entry.processingUntil = new Date(Date.now() + 60_000);

    await (service as any).processResetOutbox();
    expect(sendMail).not.toHaveBeenCalled();
    expect(entry.status).toBe('processing');
    expect(entry.processingOwner).toBe('other-worker');

    entry.processingUntil = new Date(Date.now() - 1_000);

    await (service as any).processResetOutbox();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(entry.status).toBe('completed');
    expect(entry.processingOwner).toBeUndefined();
    expect(entry.processingUntil).toBeUndefined();
  });

  it('releases the delivery lease when a delivery attempt fails', async () => {
    await service.register({
      email: 'failease@gatedelay.com',
      password: validPassword,
    });
    await service.forgotPassword({ email: 'failease@gatedelay.com' });
    sendMail.mockRejectedValueOnce(new Error('smtp down'));

    await (service as any).processResetOutbox();

    const outbox = (service as any).resetOutbox as Map<string, any>;
    const entry = [...outbox.values()][0];
    expect(entry.status).toBe('pending');
    expect(entry.attempts).toBe(1);
    expect(entry.processingOwner).toBeUndefined();
    expect(entry.processingUntil).toBeUndefined();
  });

  it('JwtStrategy validate method throws UnauthorizedException when sub is missing', async () => {
    const mockConfig = {
      get: jest.fn(() => 'jwtsecret'),
    } as unknown as ConfigService;
    const strategy = new JwtStrategy(mockConfig);
    await expect(
      strategy.validate({ sub: '', email: 'test@example.com' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('JwtStrategy keeps role claims available on the request user', async () => {
    const mockConfig = {
      get: jest.fn(() => 'jwtsecret'),
    } as unknown as ConfigService;
    const strategy = new JwtStrategy(mockConfig);

    await expect(
      strategy.validate({
        sub: 'user-123',
        email: 'test@example.com',
        role: 'market_admin',
        roles: ['market_admin', 'settlement_admin'],
      }),
    ).resolves.toMatchObject({
      id: 'user-123',
      email: 'test@example.com',
      role: 'market_admin',
      roles: ['market_admin', 'settlement_admin'],
    });
  });

  describe('Google identity token verification hardening (#1443)', () => {
    const validClientId = 'test-google-client-id.apps.googleusercontent.com';
    let originalFetch: typeof global.fetch;

    beforeEach(() => {
      originalFetch = global.fetch;
    });

    afterEach(() => {
      global.fetch = originalFetch;
    });

    const createValidPayload = (overrides = {}) => ({
      iss: 'https://accounts.google.com',
      aud: validClientId,
      sub: 'google-user-sub-12345',
      email: 'pilot@gatedelay.com',
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 3600,
      name: 'Pilot User',
      ...overrides,
    });

    it('successfully verifies a valid Google identity token with boolean email_verified', async () => {
      const payload = createValidPayload({ email_verified: true });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      const result = await service.socialLogin({
        provider: 'google',
        accessToken: 'valid-google-id-token',
      });

      expect(result).toBeDefined();
      expect(result.user).toMatchObject({
        email: 'pilot@gatedelay.com',
        name: 'Pilot User',
      });
      expect(global.fetch).toHaveBeenCalledWith(
        'https://oauth2.googleapis.com/tokeninfo?id_token=valid-google-id-token',
      );
    });

    it('successfully verifies a valid Google identity token with string email_verified="true"', async () => {
      const payload = createValidPayload({ email_verified: 'true' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      const result = await service.socialLogin({
        provider: 'google',
        accessToken: 'valid-token-string-truthy',
      });

      expect(result.user.email).toBe('pilot@gatedelay.com');
    });

    it('accepts alternative standard Google issuer accounts.google.com without protocol', async () => {
      const payload = createValidPayload({ iss: 'accounts.google.com' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      const result = await service.socialLogin({
        provider: 'google',
        accessToken: 'valid-alt-issuer-token',
      });

      expect(result.user.email).toBe('pilot@gatedelay.com');
    });

    it('rejects identity token when email_verified is false', async () => {
      const payload = createValidPayload({ email_verified: false });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'unverified-email-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Email not verified'));
    });

    it('rejects identity token when email_verified is string "false" (preventing truthiness bypass)', async () => {
      const payload = createValidPayload({ email_verified: 'false' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'string-false-email-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Email not verified'));
    });

    it('rejects identity token when issuer is untrusted/malicious', async () => {
      const payload = createValidPayload({ iss: 'https://attacker.com' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'bad-issuer-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid token issuer'));
    });

    it('rejects identity token when audience does not match GOOGLE_OAUTH_CLIENT_ID', async () => {
      const payload = createValidPayload({
        aud: 'another-client-id.apps.googleusercontent.com',
      });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'wrong-audience-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid audience'));
    });

    it('rejects identity token when token is expired', async () => {
      const payload = createValidPayload({
        exp: Math.floor(Date.now() / 1000) - 30, // 30 seconds ago
      });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'expired-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Token expired'));
    });

    it('rejects identity token when exp is missing or non-numeric', async () => {
      const payload = createValidPayload({ exp: undefined });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'no-exp-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Token expired'));
    });

    it('rejects identity token when sub (subject) is missing or blank', async () => {
      const payload = createValidPayload({ sub: '   ' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'blank-sub-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid token subject'));
    });

    it('rejects identity token when email is missing or empty', async () => {
      const payload = createValidPayload({ email: '' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => payload,
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'empty-email-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid token email'));
    });

    it('rejects identity token when token response returns non-200 status', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'invalid-token-from-google',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid Google token'));
    });

    it('rejects when token is empty or whitespace', async () => {
      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: '   ',
        }),
      ).rejects.toThrow(
        new UnauthorizedException('Google identity token is required'),
      );
    });

    it('rejects with BadRequestException when GOOGLE_OAUTH_CLIENT_ID is not configured', async () => {
      configService.get = jest.fn((key: string, fallback?: string) => {
        if (key === 'GOOGLE_OAUTH_CLIENT_ID') return undefined;
        if (key === 'SOCIAL_LOGIN_PROVIDERS') return 'google';
        return fallback;
      });

      await expect(
        service.socialLogin({
          provider: 'google',
          accessToken: 'some-token',
        }),
      ).rejects.toThrow(
        new BadRequestException('Google OAuth is not properly configured'),
      );
    });
  });
});

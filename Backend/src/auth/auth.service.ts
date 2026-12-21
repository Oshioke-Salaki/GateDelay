import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import * as nodemailer from 'nodemailer';
import {
  RegisterDto,
  LoginDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  SocialLoginDto,
  LinkSocialAccountDto,
} from './dto/auth.dto';
import { DeviceInfoDto } from './dto/session.dto';
import { User } from './entities/user.entity';
import { Session } from './entities/session.entity';
import { PasswordReset } from './entities/password-reset.entity';
import { ResetOutboxEntry } from './entities/reset-outbox.entity';
import { ProviderIdentity } from './entities/provider-identity.entity';
import { UsedRefreshToken } from './entities/used-refresh-token.entity';
import { normalizeEmail } from './email-normalization';
import {
  GoogleIdTokenPayload,
  VerifiedSocialProfile,
} from './interfaces/google-token.interface';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  // In-memory stores — replace with a real DB in production
  private users: Map<string, User> = new Map();
  private usersByEmail: Map<string, string> = new Map(); // email -> id
  private sessions: Map<string, Session> = new Map(); // sessionId -> Session
  private passwordResets: Map<string, PasswordReset> = new Map(); // tokenHash -> PasswordReset
  private resetOutbox: Map<string, ResetOutboxEntry> = new Map(); // id -> ResetOutboxEntry
  private resetsByUserId: Map<string, Set<string>> = new Map(); // userId -> Set<resetId>
  private providerIdentities: Map<string, ProviderIdentity> = new Map(); // provider:subject -> identity
  private providerIdentitiesByUser: Map<string, Set<string>> = new Map();
  private usedRefreshTokens: Map<string, UsedRefreshToken> = new Map(); // tokenId -> replay record
  private refreshRotationLocks: Set<string> = new Set();
  // Worker identity + run claim for password-reset outbox delivery leases
  private readonly resetOutboxWorkerId = `reset-outbox-${process.pid}-${crypto.randomUUID()}`;
  private resetOutboxRunClaimed = false;

  constructor(
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {
    this.startResetOutboxProcessor();
    this.startSessionCleanup();
    this.startUsedRefreshTokenCleanup();
  }

  async register(dto: RegisterDto, deviceInfo?: DeviceInfoDto) {
    const email = normalizeEmail(dto.email);
    if (this.usersByEmail.has(email)) {
      throw new ConflictException('Email already registered');
    }
    const id = uuidv4();
    const hashed = await bcrypt.hash(dto.password, 10);
    const user: User = {
      id,
      email,
      password: hashed,
      name: dto.name,
      provider: 'local',
      createdAt: new Date(),
    };
    this.users.set(id, user);
    this.usersByEmail.set(email, id);
    return this.generateTokens(user, deviceInfo);
  }

  async login(dto: LoginDto, deviceInfo?: DeviceInfoDto) {
    const userId = this.usersByEmail.get(normalizeEmail(dto.email));
    if (!userId) throw new UnauthorizedException('Invalid credentials');
    const user = this.users.get(userId)!;
    if (!user.password) throw new UnauthorizedException('Use social login');
    const valid = await bcrypt.compare(dto.password, user.password);
    if (!valid) throw new UnauthorizedException('Invalid credentials');
    return this.generateTokens(user, deviceInfo);
  }

  async socialLogin(dto: SocialLoginDto, deviceInfo?: DeviceInfoDto) {
    const profile = await this.verifySocialToken(dto.provider, dto.accessToken);
    const email = normalizeEmail(profile.email);
    const identityKey = this.providerIdentityKey(dto.provider, profile.id);
    const existingIdentity = this.providerIdentities.get(identityKey);

    if (existingIdentity && !existingIdentity.unlinkedAt) {
      const linkedUser = this.users.get(existingIdentity.userId);
      if (!linkedUser) {
        throw new UnauthorizedException('Social account is unavailable');
      }
      return this.generateTokens(linkedUser, deviceInfo);
    }

    const emailUserId = this.usersByEmail.get(email);
    if (emailUserId) {
      throw new ConflictException(
        'An account with this email already exists. Authenticate and explicitly link the social account.',
      );
    }

    const userId = uuidv4();
    const user: User = {
      id: userId,
      email,
      name: profile.name,
      provider: dto.provider,
      providerId: profile.id,
      createdAt: new Date(),
    };
    this.users.set(userId, user);
    this.usersByEmail.set(email, userId);
    this.attachProviderIdentity(user, dto.provider, profile.id, email);
    return this.generateTokens(user, deviceInfo);
  }

  async linkSocialAccount(dto: LinkSocialAccountDto, userId: string) {
    const user = this.users.get(userId);
    if (!user) {
      throw new UnauthorizedException('Invalid account');
    }
    if (!user.password) {
      throw new BadRequestException('Password authentication is required');
    }
    const passwordValid = await bcrypt.compare(dto.password, user.password);
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const profile = await this.verifySocialToken(dto.provider, dto.accessToken);
    const identityKey = this.providerIdentityKey(dto.provider, profile.id);
    const existingIdentity = this.providerIdentities.get(identityKey);
    if (
      existingIdentity &&
      !existingIdentity.unlinkedAt &&
      existingIdentity.userId !== userId
    ) {
      throw new ConflictException('This social account is already linked');
    }
    if (
      existingIdentity &&
      existingIdentity.userId === userId &&
      !existingIdentity.unlinkedAt
    ) {
      return { message: 'Social account already linked' };
    }

    this.attachProviderIdentity(
      user,
      dto.provider,
      profile.id,
      normalizeEmail(profile.email),
    );
    return { message: 'Social account linked successfully' };
  }

  async linkGoogleAccount(
    userId: string,
    accessToken: string,
    password: string,
  ) {
    return this.linkSocialAccount(
      { provider: 'google', accessToken, password },
      userId,
    );
  }

  async unlinkSocialAccount(userId: string, provider: 'google' | 'twitter') {
    const user = this.users.get(userId);
    if (!user) {
      throw new UnauthorizedException('Invalid account');
    }

    const identityIds = this.providerIdentitiesByUser.get(userId);
    const identityId = identityIds
      ? [...identityIds].find(
          (key) => this.providerIdentities.get(key)?.provider === provider,
        )
      : undefined;
    if (!identityId) {
      throw new BadRequestException('Social account is not linked');
    }
    const identity = this.providerIdentities.get(identityId);
    if (!identity || identity.unlinkedAt) {
      throw new BadRequestException('Social account is not linked');
    }

    if (!user.password && !this.hasOtherUsableIdentity(userId, identityId)) {
      throw new BadRequestException(
        'Account must retain at least one authentication method',
      );
    }

    identity.unlinkedAt = new Date();
    identity.updatedAt = identity.unlinkedAt;
    identityIds?.delete(identityId);
    if (provider === user.provider) {
      user.provider = user.password ? 'local' : undefined;
      user.providerId = undefined;
    }
    return { message: 'Social account unlinked successfully' };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const userId = this.usersByEmail.get(normalizeEmail(dto.email));

    // Always return the same response to prevent email enumeration
    const standardResponse = {
      message: 'If the email exists, a reset link was sent',
    };

    if (!userId) {
      return standardResponse;
    }

    const user = this.users.get(userId)!;
    const resetId = uuidv4();
    const rawToken = uuidv4();
    const tokenHash = this.hashToken(rawToken);

    // Create password reset record with hashed token
    const passwordReset: PasswordReset = {
      id: resetId,
      userId,
      tokenHash,
      encryptedToken: this.encryptResetToken(rawToken),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000), // 1 hour
      consumed: false,
    };

    this.passwordResets.set(tokenHash, passwordReset);

    if (!this.resetsByUserId.has(userId)) {
      this.resetsByUserId.set(userId, new Set());
    }
    this.resetsByUserId.get(userId)!.add(resetId);

    // Create outbox entry for idempotent email delivery
    const outboxEntry: ResetOutboxEntry = {
      id: resetId,
      email: user.email,
      tokenHash,
      resetRequestId: resetId,
      createdAt: new Date(),
      attempts: 0,
      status: 'pending',
    };

    this.resetOutbox.set(resetId, outboxEntry);

    // Return immediately, email will be sent asynchronously
    return standardResponse;
  }

  async resetPassword(dto: ResetPasswordDto) {
    const tokenHash = this.hashToken(dto.token);
    const passwordReset = this.passwordResets.get(tokenHash);

    if (!passwordReset) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    // Check expiration
    if (passwordReset.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    // Check if already consumed (atomic consumption)
    if (passwordReset.consumed) {
      throw new BadRequestException('Reset token already used');
    }

    const user = this.users.get(passwordReset.userId);
    if (!user) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);
    if (passwordReset.consumed) {
      throw new BadRequestException('Reset token already used');
    }

    // Hash and conditional consumption are sequenced before any irreversible mutation.
    passwordReset.consumed = true;
    passwordReset.consumedAt = new Date();

    user.password = hashedPassword;
    user.resetToken = undefined;
    user.resetTokenExpiry = undefined;

    for (const reset of this.passwordResets.values()) {
      if (
        reset.userId === user.id &&
        !reset.consumed &&
        reset.id !== passwordReset.id
      ) {
        reset.consumed = true;
        reset.consumedAt = new Date();
      }
    }

    for (const outbox of this.resetOutbox.values()) {
      if (
        outbox.resetRequestId === passwordReset.id ||
        this.passwordResets.get(outbox.tokenHash)?.userId === user.id
      ) {
        if (outbox.status !== 'completed') {
          outbox.status = 'expired';
          outbox.processingUntil = undefined;
          outbox.processingOwner = undefined;
          outbox.completedAt = new Date();
        }
      }
    }

    await this.logoutAll(user.id);

    this.logger.log(`Password reset successfully for user ${user.id}`);

    return { message: 'Password reset successfully' };
  }

  async refreshTokens(refreshToken: string, deviceInfo?: DeviceInfoDto) {
    try {
      const payload = this.jwtService.verify(refreshToken, {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
      });

      const user = this.users.get(payload.sub);
      if (!user || !payload.jti) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      const replayRecord = this.usedRefreshTokens.get(payload.jti);
      if (replayRecord || user.usedRefreshTokenIds?.has(payload.jti)) {
        await this.logoutAll(user.id);
        throw new UnauthorizedException('Token reuse detected');
      }

      if (this.refreshRotationLocks.has(payload.jti)) {
        throw new UnauthorizedException('Token rotation already in progress');
      }
      this.refreshRotationLocks.add(payload.jti);

      const tokenHash = this.hashRefreshToken(refreshToken);
      // Each device has its own active refresh-token verifier.
      const session = Array.from(this.sessions.values()).find(
        (s) => s.refreshTokenHash === tokenHash && s.userId === payload.sub,
      );

      if (!session) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      // Check if session expired
      if (session.expiresAt < new Date()) {
        this.sessions.delete(session.id);
        this.refreshRotationLocks.delete(payload.jti);
        throw new UnauthorizedException('Session expired');
      }

      if (!user.usedRefreshTokenIds) {
        user.usedRefreshTokenIds = new Set();
      }
      user.usedRefreshTokenIds.add(payload.jti);

      const refreshExpiresAt =
        typeof payload.exp === 'number'
          ? new Date(payload.exp * 1000)
          : session.expiresAt;
      const graceMs = this.parseExpiry(
        this.configService.get<string>('REFRESH_REPLAY_GRACE', '5m'),
      );
      const now = new Date();
      const replayExpiresAt = new Date(refreshExpiresAt.getTime() + graceMs);
      this.usedRefreshTokens.set(payload.jti, {
        id: payload.jti,
        userId: user.id,
        tokenId: payload.jti,
        consumedAt: now,
        refreshTokenExpiresAt: refreshExpiresAt,
        replayGraceExpiresAt: replayExpiresAt,
      });

      try {
        const result = this.generateTokens(user, deviceInfo, session.id);
        this.refreshRotationLocks.delete(payload.jti);
        return result;
      } catch (error) {
        this.refreshRotationLocks.delete(payload.jti);
        throw error;
      }
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async logout(userId: string, sessionId?: string) {
    if (sessionId) {
      // Logout specific session
      const session = this.sessions.get(sessionId);
      if (session && session.userId === userId) {
        this.sessions.delete(sessionId);
        return { message: 'Session logged out successfully' };
      }
      throw new NotFoundException('Session not found');
    }

    // Default: logout all sessions
    return this.logoutAll(userId);
  }

  async logoutAll(userId: string) {
    const user = this.users.get(userId);
    if (user) {
      user.refreshTokenHash = undefined;
      user.refreshTokenId = undefined;
      user.usedRefreshTokenIds = new Set();
    }
    const userSessions = Array.from(this.sessions.values()).filter(
      (s) => s.userId === userId,
    );

    for (const session of userSessions) {
      this.sessions.delete(session.id);
    }

    return {
      message: 'All sessions logged out successfully',
      sessionsTerminated: userSessions.length,
    };
  }

  async getUserSessions(userId: string): Promise<Session[]> {
    return Array.from(this.sessions.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
  }

  private generateTokens(
    user: User,
    deviceInfo?: DeviceInfoDto,
    existingSessionId?: string,
  ) {
    const jti = crypto.randomBytes(32).toString('hex');
    const payload = { sub: user.id, email: user.email };
    const accessToken = this.jwtService.sign(payload);
    const refreshToken = this.jwtService.sign(
      { ...payload, jti },
      {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: this.configService.get<string>(
          'JWT_REFRESH_EXPIRES_IN',
          '7d',
        ) as any,
      },
    );

    const sessionId = existingSessionId || uuidv4();
    const expiresIn = this.configService.get<string>(
      'JWT_REFRESH_EXPIRES_IN',
      '7d',
    );
    const expiresMs = this.parseExpiry(expiresIn);

    const existingSession = existingSessionId
      ? this.sessions.get(existingSessionId)
      : undefined;
    const session: Session = {
      id: sessionId,
      userId: user.id,
      refreshTokenHash: this.hashRefreshToken(refreshToken),
      deviceInfo: deviceInfo?.deviceInfo ?? existingSession?.deviceInfo,
      ipAddress: deviceInfo?.ipAddress ?? existingSession?.ipAddress,
      userAgent: deviceInfo?.userAgent ?? existingSession?.userAgent,
      createdAt: existingSessionId
        ? this.sessions.get(existingSessionId)?.createdAt || new Date()
        : new Date(),
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + expiresMs),
    };

    this.sessions.set(sessionId, session);

    return {
      accessToken,
      refreshToken,
      sessionId,
      user: { id: user.id, email: user.email, name: user.name },
    };
  }

  /**
   * BE-006: Hash refresh token for secure storage
   * Uses SHA-256 to create a one-way verifier
   */
  private hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * BE-004: Verify social provider tokens with proper configuration checking
   * Validates issuer, audience, expiry, and identity based on enabled providers
   */
  private parseExpiry(expiry: string): number {
    const match = expiry.match(/^(\d+)([smhd])$/);
    if (!match) return 7 * 24 * 60 * 60 * 1000; // default 7 days

    const value = parseInt(match[1], 10);
    const unit = match[2];

    switch (unit) {
      case 's':
        return value * 1000;
      case 'm':
        return value * 60 * 1000;
      case 'h':
        return value * 60 * 60 * 1000;
      case 'd':
        return value * 24 * 60 * 60 * 1000;
      default:
        return 7 * 24 * 60 * 60 * 1000;
    }
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private resetDeliveryKey(): Buffer {
    const secret =
      this.configService.get<string>('PASSWORD_RESET_DELIVERY_SECRET') ||
      this.configService.get<string>('JWT_REFRESH_SECRET') ||
      'development-only-reset-delivery-key';
    return crypto.createHash('sha256').update(secret).digest();
  }

  private encryptResetToken(token: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(
      'aes-256-gcm',
      this.resetDeliveryKey(),
      iv,
    );
    const ciphertext = Buffer.concat([
      cipher.update(token, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, ciphertext]).toString('base64');
  }

  private decryptResetToken(payload: string): string {
    const encoded = Buffer.from(payload, 'base64');
    const iv = encoded.subarray(0, 12);
    const tag = encoded.subarray(12, 28);
    const ciphertext = encoded.subarray(28);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.resetDeliveryKey(),
      iv,
    );
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  }

  private startSessionCleanup(): void {
    setInterval(
      () => {
        const now = new Date();
        for (const [sessionId, session] of this.sessions.entries()) {
          if (session.expiresAt < now) {
            this.sessions.delete(sessionId);
          }
        }
      },
      60 * 60 * 1000,
    ); // Run every hour
  }

  cleanupUsedRefreshTokenHistory(now = new Date()): number {
    let removed = 0;
    for (const [tokenId, record] of this.usedRefreshTokens.entries()) {
      if (record.replayGraceExpiresAt <= now) {
        this.usedRefreshTokens.delete(tokenId);
        const user = this.users.get(record.userId);
        user?.usedRefreshTokenIds?.delete(tokenId);
        removed++;
      }
    }
    return removed;
  }

  private startUsedRefreshTokenCleanup(): void {
    setInterval(
      () => {
        this.cleanupUsedRefreshTokenHistory();
      },
      60 * 60 * 1000,
    );
  }

  private startResetOutboxProcessor(): void {
    setInterval(() => {
      void this.processResetOutbox();
    }, 10_000); // Process every 10 seconds
  }

  private async processResetOutbox(): Promise<void> {
    // Claim the delivery run so overlapping timer ticks or concurrent callers
    // cannot walk the outbox at the same time.
    if (this.resetOutboxRunClaimed) {
      return;
    }
    this.resetOutboxRunClaimed = true;
    try {
      const now = new Date();
      for (const entry of this.resetOutbox.values()) {
        if (entry.status === 'processing') {
          if (entry.processingOwner === this.resetOutboxWorkerId) {
            // Already claimed by this worker; nothing to do.
            continue;
          }
          if (entry.processingUntil && entry.processingUntil > now) {
            // Another worker holds an unexpired lease on this entry.
            continue;
          }
          // Lease expired: release it so the entry can be reclaimed below.
          entry.status = 'pending';
          entry.processingOwner = undefined;
          entry.processingUntil = undefined;
          entry.error = undefined;
        }
        if (
          entry.status !== 'pending' ||
          entry.attempts >= 3 ||
          (entry.nextAttemptAt && entry.nextAttemptAt > now)
        ) {
          continue;
        }

        // Claim the entry through a lease before any delivery work starts.
        entry.status = 'processing';
        entry.processingOwner = this.resetOutboxWorkerId;
        entry.processingUntil = new Date(Date.now() + 30_000);

        try {
          const passwordReset = this.passwordResets.get(entry.tokenHash);
          if (!passwordReset) {
            entry.status = 'dead_letter';
            entry.error = 'Password reset record not found';
            entry.processingOwner = undefined;
            entry.processingUntil = undefined;
            continue;
          }

          if (passwordReset.expiresAt < new Date()) {
            entry.status = 'expired';
            entry.processingOwner = undefined;
            entry.processingUntil = undefined;
            continue;
          }
          if (passwordReset.consumed) {
            entry.status = 'completed';
            entry.completedAt = new Date();
            entry.processingOwner = undefined;
            entry.processingUntil = undefined;
            continue;
          }
          if (!passwordReset.encryptedToken) {
            entry.status = 'dead_letter';
            entry.error = 'Secure reset delivery data unavailable';
            entry.processingOwner = undefined;
            entry.processingUntil = undefined;
            continue;
          }

          const rawToken = this.decryptResetToken(passwordReset.encryptedToken);
          entry.lastAttemptAt = new Date();
          // Refresh the lease so it covers the delivery attempt itself.
          entry.processingUntil = new Date(Date.now() + 30_000);
          await this.sendResetEmail(entry.email, rawToken);
          entry.attempts++;
          entry.status = 'completed';
          entry.sentAt = new Date();
          entry.completedAt = new Date();
          entry.processingOwner = undefined;
          entry.processingUntil = undefined;
          entry.error = undefined;
          passwordReset.encryptedToken = undefined;
          this.logger.log('Password reset delivery completed');
        } catch (error) {
          entry.attempts++;
          entry.lastAttemptAt = new Date();
          entry.processingOwner = undefined;
          entry.processingUntil = undefined;
          entry.error = 'Password reset delivery failed';
          if (entry.attempts >= 3) {
            entry.status = 'dead_letter';
            this.logger.error('Password reset delivery reached retry limit');
          } else {
            entry.status = 'pending';
            entry.nextAttemptAt = new Date(
              Date.now() + 1000 * Math.pow(2, entry.attempts - 1),
            );
          }
        }
      }
    } finally {
      this.resetOutboxRunClaimed = false;
    }
  }

  cleanupResetOutbox(
    now = new Date(),
    retentionMs = 30 * 24 * 60 * 60 * 1000,
  ): number {
    let removed = 0;
    for (const [id, entry] of this.resetOutbox.entries()) {
      if (
        ['completed', 'dead_letter', 'expired'].includes(entry.status) &&
        entry.createdAt.getTime() + retentionMs <= now.getTime()
      ) {
        this.resetOutbox.delete(id);
        removed++;
      }
    }
    return removed;
  }

  private providerIdentityKey(
    provider: 'google' | 'twitter',
    providerSubject: string,
  ): string {
    return `${provider}:${providerSubject}`;
  }

  private attachProviderIdentity(
    user: User,
    provider: 'google' | 'twitter',
    providerSubject: string,
    email: string,
  ): ProviderIdentity {
    const key = this.providerIdentityKey(provider, providerSubject);
    const now = new Date();
    const identity: ProviderIdentity = {
      id: uuidv4(),
      userId: user.id,
      provider,
      providerSubject,
      email,
      createdAt: now,
      updatedAt: now,
      linkedAt: now,
    };
    this.providerIdentities.set(key, identity);
    if (!this.providerIdentitiesByUser.has(user.id)) {
      this.providerIdentitiesByUser.set(user.id, new Set());
    }
    this.providerIdentitiesByUser.get(user.id)!.add(key);
    user.provider = provider;
    user.providerId = providerSubject;
    return identity;
  }

  private hasOtherUsableIdentity(
    userId: string,
    excludedIdentityKey: string,
  ): boolean {
    const keys = this.providerIdentitiesByUser.get(userId);
    if (!keys) return false;
    return [...keys].some((key) => {
      if (key === excludedIdentityKey) return false;
      const identity = this.providerIdentities.get(key);
      return identity && !identity.unlinkedAt;
    });
  }

  private async verifySocialToken(
    provider: string,
    accessToken: string,
  ): Promise<{ id: string; email: string; name: string }> {
    const enabledProviders = this.configService
      .get<string>('SOCIAL_LOGIN_PROVIDERS', '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);

    // BE-004: Check if provider is enabled
    if (!enabledProviders.includes(provider)) {
      throw new BadRequestException(
        `Social login via ${provider} is not enabled`,
      );
    }

    // BE-004: Implement provider-specific verification
    switch (provider) {
      case 'google':
        return await this.verifyGoogleToken(accessToken);
      case 'twitter':
        return await this.verifyTwitterToken(accessToken);
      default:
        throw new BadRequestException(
          `Social login via ${provider} not yet configured`,
        );
    }
  }

  /**
   * BE-004 / #1443: Verify Google OAuth identity token
   * Strictly validates accepted token type, issuer, audience, expiry, subject,
   * and email verification truthiness.
   */
  private async verifyGoogleToken(
    token: string,
  ): Promise<VerifiedSocialProfile> {
    if (!token || typeof token !== 'string' || !token.trim()) {
      throw new UnauthorizedException('Google identity token is required');
    }

    const googleClientId = this.configService.get<string>(
      'GOOGLE_OAUTH_CLIENT_ID',
    );
    if (!googleClientId) {
      throw new BadRequestException('Google OAuth is not properly configured');
    }

    try {
      const response = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token.trim())}`,
      );

      if (!response.ok) {
        throw new UnauthorizedException('Invalid Google token');
      }

      const payload = (await response.json()) as GoogleIdTokenPayload;

      // 1. Strict Issuer Validation:
      // Google OIDC identity tokens must be issued by accounts.google.com or https://accounts.google.com
      const validIssuers = [
        'https://accounts.google.com',
        'accounts.google.com',
      ];
      if (
        !payload.iss ||
        typeof payload.iss !== 'string' ||
        !validIssuers.includes(payload.iss)
      ) {
        throw new UnauthorizedException('Invalid token issuer');
      }

      // 2. Strict Audience Validation:
      // aud must strictly match the configured Google OAuth client ID
      if (
        !payload.aud ||
        typeof payload.aud !== 'string' ||
        payload.aud !== googleClientId
      ) {
        throw new UnauthorizedException('Invalid audience');
      }

      // 3. Strict Subject Validation:
      // sub is the unique Google user identifier and must be a non-empty string
      if (
        !payload.sub ||
        typeof payload.sub !== 'string' ||
        !payload.sub.trim()
      ) {
        throw new UnauthorizedException('Invalid token subject');
      }

      // 4. Strict Expiry Validation:
      // exp must be a valid numeric timestamp in seconds and must not be expired
      const exp = Number(payload.exp);
      if (!payload.exp || isNaN(exp) || exp * 1000 <= Date.now()) {
        throw new UnauthorizedException('Token expired');
      }

      // 5. Strict Email & Email-Verification Truthiness Validation:
      // Google returns email_verified as boolean or string ('true' / 'false').
      // Enforce strict truthiness checks (must be strictly true or 'true', not false or 'false')
      const isEmailVerified =
        payload.email_verified === true || payload.email_verified === 'true';
      if (!isEmailVerified) {
        throw new UnauthorizedException('Email not verified');
      }

      if (
        !payload.email ||
        typeof payload.email !== 'string' ||
        !payload.email.trim()
      ) {
        throw new UnauthorizedException('Invalid token email');
      }

      return {
        id: payload.sub.trim(),
        email: payload.email.trim(),
        name:
          payload.name &&
          typeof payload.name === 'string' &&
          payload.name.trim()
            ? payload.name.trim()
            : payload.email.trim(),
      };
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new UnauthorizedException('Failed to verify Google token');
    }
  }

  /**
   * BE-004: Verify Twitter OAuth token
   * Checks issuer, audience, and expiry
   */
  private async verifyTwitterToken(
    token: string,
  ): Promise<{ id: string; email: string; name: string }> {
    const twitterClientId = this.configService.get<string>(
      'TWITTER_OAUTH_CLIENT_ID',
    );
    if (!twitterClientId) {
      throw new BadRequestException('Twitter OAuth is not properly configured');
    }

    try {
      // In production, use Twitter API v2 to verify token
      // const response = await fetch('https://api.twitter.com/2/users/me', {
      //   headers: { Authorization: `Bearer ${token}` },
      // });

      // Placeholder for demonstration
      throw new BadRequestException(
        'Twitter OAuth verification not yet implemented',
      );
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new UnauthorizedException('Failed to verify Twitter token');
    }
  }

  private async sendResetEmail(email: string, token: string) {
    const transporter = nodemailer.createTransport({
      host: this.configService.get('SMTP_HOST'),
      port: this.configService.get<number>('SMTP_PORT'),
      auth: {
        user: this.configService.get('SMTP_USER'),
        pass: this.configService.get('SMTP_PASS'),
      },
    });
    const resetUrl = `${this.configService.get('FRONTEND_URL', 'http://localhost:3001')}/reset-password?token=${token}`;
    await transporter.sendMail({
      from: this.configService.get('EMAIL_FROM', 'noreply@gatedelay.com'),
      to: email,
      subject: 'GateDelay - Password Reset',
      html: `<p>Click <a href="${resetUrl}">here</a> to reset your password. Link expires in 1 hour.</p>`,
    });
  }
}

export interface UsedRefreshToken {
  id: string;
  userId: string;
  tokenId: string;
  consumedAt: Date;
  refreshTokenExpiresAt: Date;
  replayGraceExpiresAt: Date;
}

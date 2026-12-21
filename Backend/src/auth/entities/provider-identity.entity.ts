export interface ProviderIdentity {
  id: string;
  userId: string;
  provider: 'google' | 'twitter';
  providerSubject: string;
  email?: string;
  createdAt: Date;
  updatedAt: Date;
  linkedAt: Date;
  unlinkedAt?: Date;
}

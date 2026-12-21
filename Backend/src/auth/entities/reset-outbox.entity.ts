export interface ResetOutboxEntry {
  id: string;
  email: string;
  tokenHash: string;
  resetRequestId: string;
  createdAt: Date;
  attempts: number;
  lastAttemptAt?: Date;
  nextAttemptAt?: Date;
  processingUntil?: Date;
  processingOwner?: string;
  sentAt?: Date;
  completedAt?: Date;
  status:
    | 'pending'
    | 'processing'
    | 'sent'
    | 'completed'
    | 'failed'
    | 'dead_letter'
    | 'expired';
  error?: string;
}

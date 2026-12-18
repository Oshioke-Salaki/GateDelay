const mongoose = require('mongoose');

const DELIVERY_STATUSES = [
  'queued',
  'accepted',
  'delivered',
  'bounced',
  'permanently_failed',
];

const NotificationSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, indexed: true },
    accountId: { type: String, default: null },
    type: { type: String, required: true },
    data: mongoose.Schema.Types.Mixed,
    channel: {
      type: String,
      enum: ['email', 'sms', 'webhook', 'in-app'],
      default: 'email',
    },
    read: { type: Boolean, default: false },
    // Kept for backwards compatibility; `deliveryStatus` is the source of truth.
    sentAt: { type: Date, default: Date.now },
    deliveryKey: { type: String, required: true },
    providerMessageId: { type: String, default: null },
    deliveryStatus: {
      type: String,
      enum: DELIVERY_STATUSES,
      default: 'queued',
    },
    deliveryReference: { type: String, default: null },
  },
  { timestamps: true },
);

NotificationSchema.index({ userId: 1, read: 1 });
NotificationSchema.index({ deliveryKey: 1 }, { unique: true });

/**
 * Build a stable delivery key from the domain event type, domain entity ID
 * and channel so repeated ingestion or retries map to the same record.
 */
NotificationSchema.statics.buildDeliveryKey = function buildDeliveryKey(
  eventType,
  domainId,
  channel,
) {
  const normalizedType = String(eventType || '').trim().toLowerCase();
  const normalizedDomainId = String(domainId || '').trim();
  const normalizedChannel = String(channel || 'email').trim().toLowerCase();

  if (!normalizedType || !normalizedDomainId) {
    throw new Error(
      'buildDeliveryKey requires a non-empty eventType and domainId',
    );
  }

  return `${normalizedType}:${normalizedDomainId}:${normalizedChannel}`;
};

/**
 * Find an existing notification by delivery key or create it atomically.
 * Returns the existing record instead of inserting a duplicate.
 */
NotificationSchema.statics.findOrCreateByDeliveryKey = async function findOrCreateByDeliveryKey(
  deliveryKey,
  payload = {},
) {
  if (!deliveryKey) {
    throw new Error('findOrCreateByDeliveryKey requires a deliveryKey');
  }

  const update = { $setOnInsert: { ...payload, deliveryKey } };

  const result = await this.findOneAndUpdate(
    { deliveryKey },
    update,
    {
      upsert: true,
      new: true,
      setDefaultsOnInsert: true,
      includeResultMetadata: true,
    },
  );

  const doc = result && result.value ? result.value : result;
  const created = Boolean(
    result && result.lastErrorObject && result.lastErrorObject.updatedExisting === false,
  );

  return { notification: doc, created };
};

/**
 * Transition delivery status based on provider acknowledgements or delivery
 * receipts. Only provider-driven transitions are permitted:
 *  - provider ack: sets providerMessageId and moves to `accepted`
 *  - delivery receipt: moves to `delivered`, `bounced` or `permanently_failed`
 */
NotificationSchema.methods.applyProviderUpdate = async function applyProviderUpdate(
  update = {},
) {
  const { providerMessageId, status, deliveryReference } = update;

  if (!status || !DELIVERY_STATUSES.includes(status)) {
    throw new Error(`Invalid delivery status: ${status}`);
  }

  if (status === 'queued') {
    throw new Error('deliveryStatus cannot be transitioned back to queued');
  }

  const set = { deliveryStatus: status };

  if (providerMessageId) {
    set.providerMessageId = providerMessageId;
  }

  if (deliveryReference) {
    set.deliveryReference = deliveryReference;
  }

  if (status === 'accepted' && !providerMessageId && !this.providerMessageId) {
    throw new Error(
      'Provider acknowledgement requires a providerMessageId',
    );
  }

  this.deliveryStatus = set.deliveryStatus;
  if (set.providerMessageId) this.providerMessageId = set.providerMessageId;
  if (set.deliveryReference) this.deliveryReference = set.deliveryReference;

  await this.save();
  return this;
};

module.exports =
  mongoose.models.Notification ||
  mongoose.model('Notification', NotificationSchema);
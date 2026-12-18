const Balance = require('../models/Balance');
const Deposit = require('../models/Deposit');
const Notification = require('../models/Notification');
const ledgerService = require('./ledgerService');
const idempotencyService = require('./idempotencyService');

async function getBalances(userId, asset) {
  const query = { userId };
  if (asset) query.asset = asset;
  return Balance.find(query).sort({ asset: 1 }).lean();
}

async function getBalance(userId, asset) {
  return Balance.findOne({ userId, asset }).lean();
}

async function creditConfirmedDeposit(depositId) {
  const deposit = await Deposit.findById(depositId);
  if (!deposit) {
    throw new Error(`Deposit not found: ${depositId}`);
  }

  if (deposit.balanceUpdated) {
    return {
      depositId: deposit._id,
      alreadyCredited: true,
      balanceUpdated: true,
    };
  }

  const creditResult = await ledgerService.creditConfirmedDeposit({
    depositId: deposit._id,
    userId: deposit.userId,
    asset: deposit.asset,
    amount: deposit.amount,
    idempotencyKey: String(deposit._id),
    reference: String(deposit._id),
  });

  await Deposit.updateOne(
    { _id: deposit._id },
    { $set: { balanceUpdated: true, balanceUpdatedAt: new Date() } }
  );

  return {
    depositId: deposit._id,
    alreadyCredited: Boolean(creditResult && creditResult.alreadyApplied),
    balanceUpdated: true,
    credit: creditResult,
  };
}

async function notifyDeposit(depositId) {
  const deposit = await Deposit.findById(depositId);
  if (!deposit) {
    throw new Error(`Deposit not found: ${depositId}`);
  }

  if (deposit.notificationStatus === 'sent') {
    return { depositId: deposit._id, alreadySent: true };
  }

  const deliveryKey = idempotencyService.buildDeliveryKey
    ? idempotencyService.buildDeliveryKey('deposit', deposit._id)
    : idempotencyService.getDeliveryKey('deposit', deposit._id);

  const handoff = await idempotencyService.createNotificationHandoff({
    deliveryKey,
    type: 'deposit',
    depositId: deposit._id,
    userId: deposit.userId,
    asset: deposit.asset,
    amount: deposit.amount,
  });

  const notification = await Notification.findOrCreateByDeliveryKey(deliveryKey, {
    type: 'deposit',
    depositId: deposit._id,
    userId: deposit.userId,
    asset: deposit.asset,
    amount: deposit.amount,
    handoff,
    deliveryReference: handoff && (handoff.deliveryReference || handoff.reference || handoff.id),
    status: 'pending',
  });

  try {
    await Deposit.updateOne(
      { _id: deposit._id },
      {
        $set: {
          notificationStatus: 'sent',
          notificationId: notification._id,
          notificationSentAt: new Date(),
        },
      }
    );
  } catch (err) {
    await Notification.deleteOne({ _id: notification._id });
    throw err;
  }

  return {
    depositId: deposit._id,
    notificationId: notification._id,
    deliveryKey,
    alreadySent: false,
  };
}

module.exports = {
  getBalances,
  getBalance,
  creditConfirmedDeposit,
  notifyDeposit,
};
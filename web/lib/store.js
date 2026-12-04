'use strict';

const fs = require('fs');
const path = require('path');
const { getDefaultSettings } = require('./calculator');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function getSettings() {
  ensureDataDir();
  const defaults = getDefaultSettings();
  if (!fs.existsSync(SETTINGS_FILE)) {
    return defaults;
  }
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...defaults, ...parsed };
  } catch (err) {
    return defaults;
  }
}

function saveSettings(payload) {
  ensureDataDir();
  const current = getSettings();
  const next = {
    ...current,
    enableDeposits: Boolean(payload.enableDeposits),
    defaultSelection: payload.defaultSelection === 'full' ? 'full' : 'installment',
    depositCalcType: payload.depositCalcType === 'percentage' ? 'percentage' : 'fixed',
    depositCalcValue: Math.max(0, Number(payload.depositCalcValue ?? current.depositCalcValue)),
    enableCodCharge: Boolean(payload.enableCodCharge),
    codChargeAmount: Math.max(0, Number(payload.codChargeAmount ?? current.codChargeAmount)),
    codChargeCollection: payload.codChargeCollection === 'with_rest' ? 'with_rest' : 'with_deposit',
    enableFullPaymentDiscount: Boolean(payload.enableFullPaymentDiscount),
    fullDiscountType: payload.fullDiscountType === 'fixed' ? 'fixed' : 'percentage',
    fullDiscountValue: Math.max(0, Number(payload.fullDiscountValue ?? current.fullDiscountValue)),
    rowFullDiscountLabel: String(payload.rowFullDiscountLabel || 'Full Payment Discount').trim(),
    fullDiscountBadgeTpl: String(payload.fullDiscountBadgeTpl || 'More {discount} Off').trim(),
    fullDiscountExcludeSaleItems: Boolean(payload.fullDiscountExcludeSaleItems),
    disabledGatewaysOnDeposit: Array.isArray(payload.disabledGatewaysOnDeposit)
      ? payload.disabledGatewaysOnDeposit.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : current.disabledGatewaysOnDeposit,
    disabledGatewaysOnFull: Array.isArray(payload.disabledGatewaysOnFull)
      ? payload.disabledGatewaysOnFull.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : current.disabledGatewaysOnFull,
    disabledGatewaysOnDepositExtra: String(payload.disabledGatewaysOnDepositExtra || '').trim(),
    disabledGatewaysOnFullExtra: String(payload.disabledGatewaysOnFullExtra || '').trim(),
    payNowModeATitleTpl: String(payload.payNowModeATitleTpl || 'Pay {payable_today} today').trim(),
    payNowTitleTpl: String(payload.payNowTitleTpl || 'Pay {deposit} now').trim(),
    payNowSubTpl: String(payload.payNowSubTpl || 'Cash {rest} on delivery').trim(),
    fullPayTitle: String(payload.fullPayTitle || 'Full Online Payment').trim(),
    fullPayBadge: String(payload.fullPayBadge || 'Recommended').trim(),
    fullPaySub: String(payload.fullPaySub || 'No extra COD fee').trim()
  };

  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

module.exports = {
  getSettings,
  saveSettings
};

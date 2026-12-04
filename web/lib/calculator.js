'use strict';

/**
 * Core Calculation Engine, India-Only Country Enforcement & Per-Mode Gateway Disabler (v1.6.0)
 * Ported directly from WooCommerce DPPP_Plans.
 */

const ALLOWED_COUNTRY = 'IN';

function getDefaultSettings() {
  return {
    enableDeposits: true,
    defaultSelection: 'installment', // 'installment' (Deposit) or 'full' (Full Online Payment)
    depositCalcType: 'fixed', // 'fixed' or 'percentage'
    depositCalcValue: 99,
    enableCodCharge: true,
    codChargeAmount: 40,
    codChargeCollection: 'with_deposit', // 'with_deposit' (Mode A) or 'with_rest' (Mode B)
    enableFullPaymentDiscount: false, // Disabled by default for backward compatibility
    fullDiscountType: 'percentage', // 'percentage' or 'fixed'
    fullDiscountValue: 5,
    rowFullDiscountLabel: 'Full Payment Discount',
    fullDiscountBadgeTpl: 'More {discount} Off',
    fullDiscountExcludeSaleItems: false,
    disabledGatewaysOnDeposit: [], // e.g. ['phonepe']
    disabledGatewaysOnFull: [], // e.g. ['razorpay']
    disabledGatewaysOnDepositExtra: '',
    disabledGatewaysOnFullExtra: '',
    payNowModeATitleTpl: 'Pay {payable_today} today',
    payNowTitleTpl: 'Pay {deposit} now',
    payNowSubTpl: 'Cash {rest} on delivery',
    fullPayTitle: 'Full Online Payment',
    fullPayBadge: 'Recommended',
    fullPaySub: 'No extra COD fee',
    rowPayNowLabel: 'Deposit Amount',
    rowCodChargeLabel: 'COD Fee',
    rowPayTodayLabel: 'Total Due Today',
    rowRestHomeLabel: 'Balance Due on Delivery',
    currencySymbol: '₹'
  };
}

function normalizeCountryCode(countryCode) {
  return String(countryCode || '').trim().toUpperCase();
}

function isIndiaBillingCountry(countryCode) {
  return normalizeCountryCode(countryCode) === ALLOWED_COUNTRY;
}

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

function formatCleanAmount(amount, symbol = '₹') {
  const rounded = round2(amount);
  const isWhole = Math.abs(rounded - Math.round(rounded)) < 0.001;
  return `${symbol}${isWhole ? Math.round(rounded).toLocaleString('en-IN') : rounded.toFixed(2)}`;
}

function formatDiscountBadgeText(badgeTpl, discountDisplay) {
  const cleanDisp = String(discountDisplay || '').trim();
  if (!cleanDisp) return '';
  let tpl = String(badgeTpl || '').trim();
  if (!tpl || tpl.toLowerCase() === 'more {discount} off') {
    tpl = 'More {discount} Off';
  }
  const text = tpl.replace('{discount}', cleanDisp);
  return text.replace(/\b(more|extra|off|save|flat)\b/gi, (word) => {
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  }).trim();
}

/**
 * Determine whether a gateway name/handle is disabled for the given payment mode.
 */
function isGatewayDisabledForMode(gatewayNameOrId, mode, settings = getDefaultSettings()) {
  const gw = String(gatewayNameOrId || '').trim().toLowerCase();
  if (!gw) return false;

  const baseList = mode === 'full'
    ? (Array.isArray(settings.disabledGatewaysOnFull) ? settings.disabledGatewaysOnFull : [])
    : (Array.isArray(settings.disabledGatewaysOnDeposit) ? settings.disabledGatewaysOnDeposit : []);

  const extraRaw = mode === 'full'
    ? String(settings.disabledGatewaysOnFullExtra || '')
    : String(settings.disabledGatewaysOnDepositExtra || '');

  const combined = baseList.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
  if (extraRaw.trim()) {
    extraRaw.split(',').forEach((part) => {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) combined.push(cleaned);
    });
  }

  if (combined.length === 0) return false;

  const familyKeywords = ['phonepe', 'razorpay', 'cashfree', 'payu', 'paytm'];

  for (const rule of combined) {
    if (gw === rule) return true;
    if (familyKeywords.includes(rule) && gw.includes(rule)) return true;
  }
  return false;
}

/**
 * Calculate full checkout breakdown for India ('IN') or bypass cleanly for non-India countries.
 *
 * @param {Object} params
 * @param {number} params.baseTotal - Cart total (after coupons, before COD fee)
 * @param {string} params.countryCode - ISO 3166-1 alpha-2 billing/shipping country
 * @param {string} [params.mode] - 'installment' or 'full'
 * @param {Array} [params.items] - Optional cart items for per-product deposit/discount overrides
 * @param {Object} [params.settings] - Plugin settings
 */
function calculateCheckoutBreakdown({
  baseTotal,
  countryCode,
  mode = null,
  items = [],
  settings = getDefaultSettings()
}) {
  const cleanBase = Math.max(0, round2(baseTotal));
  const symbol = settings.currencySymbol || '₹';

  // India-only enforcement: non-India or unknown country returns standard untouched checkout
  if (!settings.enableDeposits || !isIndiaBillingCountry(countryCode)) {
    return {
      active: false,
      countryCode: normalizeCountryCode(countryCode),
      mode: 'full',
      baseTotal: cleanBase,
      depositAmount: 0,
      codChargeEnabled: false,
      codCharge: 0,
      fullDiscountEnabled: false,
      fullDiscountAmount: 0,
      fullDiscountBadge: '',
      checkoutTotal: cleanBase,
      payToday: cleanBase,
      restAtHome: 0
    };
  }

  const activeMode = mode === 'full' || mode === 'installment'
    ? mode
    : (settings.defaultSelection === 'full' ? 'full' : 'installment');

  // Inspect cart items for per-product deposit overrides & discount exclusions
  let hasCustomDeposit = false;
  let customDepositSum = 0;
  let eligibleDiscountBase = 0;
  let hasCartItems = Array.isArray(items) && items.length > 0;

  if (hasCartItems) {
    for (const item of items) {
      if (item.enableForProduct === 'no') {
        return {
          active: false,
          countryCode: ALLOWED_COUNTRY,
          mode: 'full',
          baseTotal: cleanBase,
          depositAmount: 0,
          codChargeEnabled: false,
          codCharge: 0,
          fullDiscountEnabled: false,
          fullDiscountAmount: 0,
          fullDiscountBadge: '',
          checkoutTotal: cleanBase,
          payToday: cleanBase,
          restAtHome: 0
        };
      }

      const qty = Math.max(1, Number(item.quantity || 1));
      const lineTotal = Math.max(0, Number(item.lineTotal || 0));

      if (item.customDepositAmount !== undefined && item.customDepositAmount !== null && item.customDepositAmount !== '') {
        hasCustomDeposit = true;
        customDepositSum += Math.max(0, Number(item.customDepositAmount)) * qty;
      } else if (settings.depositCalcType === 'percentage') {
        const pct = Math.min(100, Math.max(1, Number(settings.depositCalcValue || 0)));
        customDepositSum += round2((lineTotal * pct) / 100);
      } else {
        customDepositSum += Math.max(0, Number(settings.depositCalcValue || 0)) * qty;
      }

      const isOnSale = Boolean(settings.fullDiscountExcludeSaleItems && item.onSale);
      const isExcluded = Boolean(item.excludeFullDiscount);
      if (!isOnSale && !isExcluded) {
        eligibleDiscountBase += lineTotal;
      }
    }
  } else {
    eligibleDiscountBase = cleanBase;
  }

  // 1. Deposit Amount
  let payNow = 0;
  if (hasCustomDeposit) {
    payNow = cleanBase > 0 && cleanBase < customDepositSum ? cleanBase : round2(customDepositSum);
  } else if (settings.depositCalcType === 'percentage') {
    const pct = Math.min(100, Math.max(1, Number(settings.depositCalcValue || 0)));
    payNow = round2((cleanBase * pct) / 100);
  } else {
    const fixedDep = Math.max(0, Number(settings.depositCalcValue || 99));
    payNow = cleanBase > 0 && cleanBase < fixedDep ? cleanBase : round2(fixedDep);
  }

  // 2. Remaining balance & COD Fee
  const baseRest = Math.max(0, round2(cleanBase - payNow));
  const codEnabled = Boolean(settings.enableCodCharge);
  const configuredCodFee = codEnabled ? Math.max(0, round2(settings.codChargeAmount || 0)) : 0;
  const isCodActive = codEnabled && configuredCodFee > 0;
  const collectionMode = settings.codChargeCollection === 'with_rest' ? 'with_rest' : 'with_deposit';

  let depositPayToday;
  let depositRestAtHome;
  let progressLeftText;
  let progressRightText;

  if (collectionMode === 'with_rest') {
    // Mode B: COD fee collected with due amount at delivery
    depositPayToday = payNow;
    depositRestAtHome = round2(baseRest + configuredCodFee);
    progressLeftText = `${formatCleanAmount(payNow, symbol)} now`;
    progressRightText = `${formatCleanAmount(depositRestAtHome, symbol)} at delivery`;
  } else {
    // Mode A: Pay Now = Deposit Amount + Extra COD Fee
    depositPayToday = round2(payNow + configuredCodFee);
    depositRestAtHome = baseRest;
    progressLeftText = `${formatCleanAmount(depositPayToday, symbol)} payable today`;
    progressRightText = `${formatCleanAmount(depositRestAtHome, symbol)} due on delivery`;
  }

  // 3. Full Payment Discount (excludes shipping and COD fees)
  const discountBase = Math.max(0, Math.min(cleanBase, round2(eligibleDiscountBase)));
  const fullDiscEnabled = Boolean(settings.enableFullPaymentDiscount);
  const fullDiscType = settings.fullDiscountType === 'fixed' ? 'fixed' : 'percentage';
  const fullDiscVal = Math.max(0, Number(settings.fullDiscountValue || 0));

  let fullDiscAmount = 0;
  let fullDiscDisplay = '';

  if (fullDiscEnabled && fullDiscVal > 0 && discountBase > 0) {
    if (fullDiscType === 'percentage') {
      const pct = Math.min(100, fullDiscVal);
      fullDiscAmount = round2((discountBase * pct) / 100);
      const cleanPct = Math.floor(pct) === pct ? String(pct) : pct.toFixed(2);
      fullDiscDisplay = `${cleanPct}%`;
    } else {
      fullDiscAmount = Math.min(discountBase, round2(fullDiscVal));
      fullDiscDisplay = formatCleanAmount(fullDiscAmount, symbol);
    }
  }

  const isFullDiscActive = fullDiscEnabled && fullDiscAmount > 0;
  const fullDiscountedTotal = Math.max(0, round2(cleanBase - fullDiscAmount));
  const fullBadgeText = isFullDiscActive
    ? formatDiscountBadgeText(settings.fullDiscountBadgeTpl, fullDiscDisplay)
    : '';

  if (activeMode === 'full') {
    return {
      active: true,
      countryCode: ALLOWED_COUNTRY,
      mode: 'full',
      baseTotal: cleanBase,
      discountEligibleBase: discountBase,
      depositAmount: payNow,
      codChargeEnabled: false,
      codCharge: 0,
      configuredCodFee,
      collectionMode,
      fullDiscountEnabled: isFullDiscActive,
      fullDiscountType: fullDiscType,
      fullDiscountValue: fullDiscVal,
      fullDiscountAmount: fullDiscAmount,
      fullDiscountBadge: fullBadgeText,
      checkoutTotal: fullDiscountedTotal,
      payToday: fullDiscountedTotal,
      restAtHome: 0,
      progressLeftText,
      progressRightText
    };
  }

  // Deposit / COD mode
  return {
    active: true,
    countryCode: ALLOWED_COUNTRY,
    mode: 'installment',
    baseTotal: cleanBase,
    discountEligibleBase: discountBase,
    depositAmount: payNow,
    codChargeEnabled: isCodActive,
    codCharge: configuredCodFee,
    configuredCodFee,
    collectionMode,
    fullDiscountEnabled: isFullDiscActive,
    fullDiscountType: fullDiscType,
    fullDiscountValue: fullDiscVal,
    fullDiscountAmount: 0,
    fullDiscountPreview: fullDiscAmount,
    fullDiscountBadge: fullBadgeText,
    checkoutTotal: round2(cleanBase + configuredCodFee),
    payToday: depositPayToday,
    restAtHome: depositRestAtHome,
    progressLeftText,
    progressRightText
  };
}

module.exports = {
  ALLOWED_COUNTRY,
  getDefaultSettings,
  normalizeCountryCode,
  isIndiaBillingCountry,
  formatCleanAmount,
  formatDiscountBadgeText,
  isGatewayDisabledForMode,
  calculateCheckoutBreakdown
};

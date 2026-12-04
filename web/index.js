'use strict';

const crypto = require('crypto');
const express = require('express');
const path = require('path');

try {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(path.join(__dirname, '..', '.env'));
  }
} catch {
  // Ignore when .env is absent (e.g. Render / Fly.io dashboard env vars)
}

const { getSettings, saveSettings } = require('./lib/store');
const {
  ALLOWED_COUNTRY,
  isIndiaBillingCountry,
  isGatewayDisabledForMode,
  calculateCheckoutBreakdown
} = require('./lib/calculator');

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Raw body capture for Shopify HMAC webhook verification
app.use(
  '/api/webhooks',
  express.raw({
    type: 'application/json',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

/**
 * Verify Shopify Webhook HMAC-SHA256 signature when SHOPIFY_API_SECRET is configured.
 */
function verifyShopifyWebhook(req) {
  const secret = process.env.SHOPIFY_API_SECRET || '';
  if (!secret) return true; // Local dev mode without secret
  const hmacHeader = req.get('X-Shopify-Hmac-Sha256') || '';
  if (!hmacHeader || !req.rawBody) return false;
  const digest = crypto.createHmac('sha256', secret).update(req.rawBody).digest('base64');
  try {
    return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(hmacHeader));
  } catch {
    return false;
  }
}

let cachedClientCredsToken = { token: '', expiresAt: 0 };

function hasShopifyAuth() {
  const shop = process.env.SHOPIFY_SHOP_DOMAIN;
  const staticToken = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
  const hasStatic = Boolean(staticToken && !staticToken.includes('xxxx'));
  const hasClientCreds = Boolean(process.env.SHOPIFY_API_KEY && process.env.SHOPIFY_API_SECRET && !process.env.SHOPIFY_API_KEY.includes('your_'));
  return Boolean(shop && (hasStatic || hasClientCreds));
}

async function getAdminAccessToken(shop) {
  const staticToken = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
  if (staticToken && !staticToken.includes('xxxx')) {
    return staticToken;
  }
  const now = Date.now();
  if (cachedClientCredsToken.token && cachedClientCredsToken.expiresAt > now + 300000) {
    return cachedClientCredsToken.token;
  }
  const clientId = process.env.SHOPIFY_API_KEY;
  const clientSecret = process.env.SHOPIFY_API_SECRET;
  if (!shop || !clientId || !clientSecret) return '';

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret
  });
  const resp = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const json = await resp.json();
  if (!resp.ok || !json.access_token) {
    throw new Error(`Shopify token exchange error: ${JSON.stringify(json)}`);
  }
  cachedClientCredsToken = {
    token: json.access_token,
    expiresAt: now + Number(json.expires_in || 86399) * 1000
  };
  return json.access_token;
}

/**
 * Helper to call Shopify Admin GraphQL API.
 */
async function shopifyGraphQL(query, variables = {}) {
  const shop = process.env.SHOPIFY_SHOP_DOMAIN;
  const token = await getAdminAccessToken(shop);
  if (!shop || !token) {
    throw new Error('Missing SHOPIFY_SHOP_DOMAIN or Shopify credentials.');
  }

  const endpoint = `https://${shop}/admin/api/2026-01/graphql.json`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': token
    },
    body: JSON.stringify({ query, variables })
  });

  const json = await resp.json();
  if (!resp.ok || json.errors) {
    throw new Error(`Shopify GraphQL error: ${JSON.stringify(json.errors || resp.statusText)}`);
  }
  return json.data;
}

/**
 * GET /api/settings — Retrieve current settings for Admin UI & Storefront selector
 */
app.get('/api/settings', (_req, res) => {
  res.json({ success: true, settings: getSettings() });
});

/**
 * POST /api/settings — Save settings from Embedded Admin UI
 */
app.post('/api/settings', (req, res) => {
  const saved = saveSettings(req.body || {});
  res.json({ success: true, settings: saved });
});

/**
 * POST /api/calculate — Compute Mode A/B Deposit, COD Fee, Full-Payment Discount & Gateway Rules
 */
app.post('/api/calculate', (req, res) => {
  const settings = getSettings();
  const { baseTotal = 0, countryCode = '', mode = null, items = [] } = req.body || {};
  const breakdown = calculateCheckoutBreakdown({ baseTotal, countryCode, mode, items, settings });

  const gateways = ['phonepe', 'razorpay', 'cashfree', 'payu', 'paytm', 'cod'];
  const disabledGateways = breakdown.active
    ? gateways.filter((gw) => isGatewayDisabledForMode(gw, breakdown.mode, settings))
    : [];

  res.json({
    success: true,
    breakdown,
    disabledGateways
  });
});

/**
 * POST /api/checkout/create (Also mounted at /api/proxy/checkout/create for Shopify App Proxy)
 *
 * Creates a Shopify Draft Order when billing/shipping country is India ('IN'):
 * - Deposit Mode ('installment'): Charges exact `payToday` (Deposit + Mode A COD fee, or Deposit only in Mode B),
 *   tags order `dppp-deposit-order`, `partial-paid-pending`, and attaches balance due on delivery as note/customAttributes.
 * - Full Payment Mode ('full'): Applies configurable Full-Payment Discount (Fixed ₹ or Percentage %) when enabled.
 * - Non-India Country: Returns `redirectUrl: '/checkout'` without altering Shopify checkout or pricing.
 */
async function handleCheckoutCreate(req, res) {
  try {
    const settings = getSettings();
    const {
      countryCode = '',
      mode = 'installment',
      items = [],
      baseTotal = 0,
      email = '',
      shippingAddress = null
    } = req.body || {};

    if (!isIndiaBillingCountry(countryCode) || !settings.enableDeposits) {
      return res.json({
        success: true,
        indiaRestricted: true,
        active: false,
        redirectUrl: '/checkout'
      });
    }

    const bd = calculateCheckoutBreakdown({ baseTotal, countryCode, mode, items, settings });

    const lineItems = [];
    if (bd.mode === 'installment') {
      lineItems.push({
        title: `Partial Deposit Payment (Order Total: ₹${bd.checkoutTotal.toFixed(2)})`,
        originalUnitPrice: bd.depositAmount.toFixed(2),
        quantity: 1,
        requiresShipping: true,
        taxable: false
      });

      if (bd.codChargeEnabled && bd.codCharge > 0 && bd.collectionMode === 'with_deposit') {
        lineItems.push({
          title: settings.rowCodChargeLabel || 'COD Fee',
          originalUnitPrice: bd.codCharge.toFixed(2),
          quantity: 1,
          requiresShipping: false,
          taxable: false
        });
      }
    } else {
      // Full Online Payment: pass cart variants with Full-Payment Discount applied if enabled
      for (const item of items) {
        lineItems.push({
          variantId: item.variantGid || undefined,
          title: item.title || 'Order Item',
          originalUnitPrice: item.unitPrice !== undefined ? Number(item.unitPrice).toFixed(2) : undefined,
          quantity: Math.max(1, Number(item.quantity || 1))
        });
      }
    }

    const note = bd.mode === 'installment'
      ? `DPPP Partial Deposit | Paid Online Today: ₹${bd.payToday.toFixed(2)} | Balance Due on Delivery (COD): ₹${bd.restAtHome.toFixed(2)} | Collection Mode: ${bd.collectionMode}`
      : `DPPP Full Online Payment | Discount Applied: ₹${bd.fullDiscountAmount.toFixed(2)}`;

    const tags = bd.mode === 'installment'
      ? ['dppp-partial-deposit', 'partial-paid', `dppp-country-${ALLOWED_COUNTRY}`]
      : ['dppp-full-payment', `dppp-country-${ALLOWED_COUNTRY}`];

    const customAttributes = [
      { key: '_dppp_payment_mode', value: bd.mode },
      { key: '_dppp_country', value: ALLOWED_COUNTRY },
      { key: '_dppp_pay_today', value: String(bd.payToday) },
      { key: '_dppp_cod_charge', value: String(bd.codCharge) },
      { key: '_dppp_rest_at_home', value: String(bd.restAtHome) },
      { key: '_dppp_checkout_total', value: String(bd.checkoutTotal) },
      { key: '_dppp_full_discount_amount', value: String(bd.fullDiscountAmount) }
    ];

    const draftInput = {
      lineItems,
      note,
      tags,
      customAttributes
    };

    if (email) {
      draftInput.email = email;
    }
    if (shippingAddress && typeof shippingAddress === 'object') {
      draftInput.shippingAddress = shippingAddress;
    }
    if (bd.mode === 'full' && bd.fullDiscountEnabled && bd.fullDiscountAmount > 0) {
      draftInput.appliedDiscount = {
        title: settings.rowFullDiscountLabel || 'Full Payment Discount',
        description: bd.fullDiscountBadge || 'Full Online Payment Discount',
        value: bd.fullDiscountType === 'percentage' ? bd.fullDiscountValue : bd.fullDiscountAmount,
        valueType: bd.fullDiscountType === 'percentage' ? 'PERCENTAGE' : 'FIXED_AMOUNT'
      };
    }

    // If Shopify credentials are not yet configured (local preview mode), return simulated draft payload
    if (!hasShopifyAuth()) {
      return res.json({
        success: true,
        simulated: true,
        breakdown: bd,
        draftInput,
        redirectUrl: '/checkout'
      });
    }

    const mutation = `
      mutation dpppDraftOrderCreate($input: DraftOrderInput!) {
        draftOrderCreate(input: $input) {
          draftOrder {
            id
            invoiceUrl
            totalPriceSet {
              shopMoney {
                amount
                currencyCode
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const data = await shopifyGraphQL(mutation, { input: draftInput });
    const result = data.draftOrderCreate;
    if (result.userErrors && result.userErrors.length > 0) {
      return res.status(400).json({ success: false, errors: result.userErrors });
    }

    return res.json({
      success: true,
      breakdown: bd,
      draftOrderId: result.draftOrder.id,
      redirectUrl: result.draftOrder.invoiceUrl
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

app.post('/api/checkout/create', handleCheckoutCreate);
app.post('/api/proxy/checkout/create', handleCheckoutCreate);

/**
 * POST /api/webhooks/orders — Shopify `orders/create` & `orders/paid` webhook handler
 * Tags India partial-deposit orders with `partial-paid` and records remaining COD balance metafields.
 */
app.post('/api/webhooks/orders', async (req, res) => {
  if (!verifyShopifyWebhook(req)) {
    return res.status(401).send('Invalid HMAC');
  }

  let order;
  try {
    order = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8')) : req.body;
  } catch {
    return res.status(400).send('Invalid JSON');
  }

  const billingCountry = order?.billing_address?.country_code || order?.shipping_address?.country_code || '';
  if (!isIndiaBillingCountry(billingCountry)) {
    // Non-India orders are never tagged or modified
    return res.status(200).json({ ignored: true, reason: 'non-india-country' });
  }

  const noteAttrs = Array.isArray(order.note_attributes) ? order.note_attributes : [];
  const modeAttr = noteAttrs.find((a) => a.name === '_dppp_payment_mode');

  if (modeAttr && modeAttr.value === 'installment' && hasShopifyAuth()) {
    try {
      const mutation = `
        mutation dpppTagPartialPaid($id: ID!, $tags: [String!]!) {
          tagsAdd(id: $id, tags: $tags) {
            node { id }
            userErrors { field message }
          }
        }
      `;
      await shopifyGraphQL(mutation, {
        id: `gid://shopify/Order/${order.id}`,
        tags: ['partial-paid', 'dppp-cod-balance-due']
      });
    } catch (err) {
      // Log error but still return 200 to Shopify webhook dispatcher
      console.error('Webhook tagging error:', err.message);
    }
  }

  return res.status(200).json({ received: true });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`DPPP Shopify App running on http://localhost:${PORT}`);
  });
}

module.exports = app;

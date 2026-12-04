# Deposit, COD & Full Payment Discount — Shopify App (v1.6.0)

This folder is a complete **Shopify App** port of the **Deposit and Partial Payment Plan** plugin, built separately in `/Users/farhan/Downloads/partial cod/shopify/` without modifying any of your WooCommerce ZIP backups.

## Features Included

1. **India-Only (`IN`) Country Enforcement**:
   - All deposit, COD fee, full-payment discount, and payment-gateway filtering rules operate strictly when the customer's shipping/billing country is India (`IN`).
   - Customers outside India use Shopify's standard checkout untouched.
2. **Mode A & Mode B Extra COD Fee Collection**:
   - **Mode A (`with_deposit`)**: `Pay Now = Deposit Amount + Extra COD Fee` (e.g., `₹99` deposit + `₹40` COD fee = `Pay ₹139 today` | `₹500 due on delivery`).
   - **Mode B (`with_rest`)**: `Pay Now = Deposit Amount` (`Pay ₹99 now` | `₹540 at delivery`).
3. **Configurable Full-Payment Discount**:
   - Fixed Amount (`₹`) or Percentage (`%`) discount when the customer selects **Full Online Payment (Recommended)**, with a centered Title Case floating top-border pill badge (`More ₹19 Off` / `More 5% Off`) and live Admin preview.
4. **Per-Mode Payment Gateway Disabler**:
   - Disable specific payment methods when **Deposit** is selected (e.g., hide **PhonePe** so **Razorpay** handles partial deposits) and disable specific payment methods when **Full Payment** is selected (e.g., hide **Razorpay** so **PhonePe** handles full payments), powered by the `dppp-payment-customization` Shopify Function.
5. **Vertically Stacked Full-Width Cards**:
   - Deposit (Row 1) and Full Online Payment (Row 2) stack vertically at 100% width on desktop, tablet, and mobile.

## How Shopify Plans Work (Basic / Grow / Advanced vs. Shopify Plus)

- **All Shopify Plans (Basic, Grow, Advanced, Plus)**:
  - Uses the **Theme App Extension** (`extensions/dppp-cart-selector`) on the Cart / Cart Drawer + the **Draft Order API** (`POST /api/checkout/create`) so customers pay only the exact Deposit + COD Fee (or discounted Full Payment) at checkout, and **Payment Customization Shopify Function** (`extensions/dppp-payment-customization`) for non-credit-card/alternative payment methods.
- **Shopify Plus**:
  - Also unlocks the **Checkout UI Extension** (`extensions/dppp-checkout-ui`) directly inside the native checkout payment step (`purchase.checkout.payment-method-list.render-before`) and full credit card customization.

## Quick Start

1. Install dependencies:
   ```bash
   cd "/Users/farhan/Downloads/partial cod/shopify"
   npm install
   cd web && npm install && cd ..
   ```
2. Copy `.env.example` to `.env` and add your Shopify Partner App credentials (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN`).
3. Run the automated calculation & gateway test suite:
   ```bash
   npm test
   ```
4. Start the app locally or deploy with Shopify CLI:
   ```bash
   npx shopify app dev
   ```
5. Open `http://localhost:3000` (or the embedded Shopify Admin app URL) to configure Deposit, COD Mode A/B, Full Payment Discount, and Gateway Disabler rules.

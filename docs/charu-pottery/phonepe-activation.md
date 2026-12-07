# PhonePe Payment Gateway — activation guide

**Status (2026-12-07):** implemented and tested against a mocked SDK. **Disabled.** No real or sandbox transaction has been made yet.

- **Live production** credentials have been received. The production token API accepted them. They are stored only in the git-ignored `Backend/.env`, together with a generated webhook username/password. `PHONEPE_ENABLED=false`, `PHONEPE_PRODUCTION_APPROVED=false`.
- SDK installed: `@phonepe-pg/pg-sdk-node@2.0.5` (pinned, exact). Its `StandardCheckoutClient` exposes `pay`, `getOrderStatus`, `refund`, `getRefundStatus(merchantRefundId)` and `validateCallback`, matching `phonepeProvider.js`.
- **Next step:** the owner provides **sandbox** (Test Mode) keys. Test steps 2–6 below with them. Then switch back to the live keys for step 7.

## What is already built

| Piece | Where |
|---|---|
| Provider module (the only code that talks to PhonePe) | `Backend/services/payments/phonepeProvider.js` |
| Provider registry + enable rules | `Backend/services/payments/index.js`, `Backend/config/payments.js` |
| Checkout → reserve stock 30 min → `pay()` → redirect | `orderService.checkout` / `initiateOnlinePayment` |
| Server-side status verification (`getOrderStatus`) | `orderService.verifyOnlinePayment` / `applyOnlineStatus` |
| Callback endpoint `POST /api/v1/payments/phonepe/callback` | `controllers/paymentController.js` |
| Refunds (`refund`, `getRefundStatus`), retry, reconcile | `orderService.startGatewayRefund` / `reconcileRefund` / `retryRefund` |
| Reservation expiry with a gateway check | `orderService.expireReservations` (runs every minute) |
| Audit trail of every gateway interaction | `PaymentTransaction` collection |

**Safety properties (tested in `tests/payments.phonepe.test.js`):**
- An order is marked paid only after the server calls the status API and checks amount = order amount and provider order id = stored id.
- A callback is never trusted alone. It is verified with the SDK's `validateCallback`, deduplicated, then re-checked with the status API.
- Duplicate callbacks are processed once. A processing error returns 500 so PhonePe retries.
- If the payment fails, or the reservation expires, stock is released. A payment that arrives late is re-allocated if stock is still available, and automatically refunded if not.
- Refunds are recorded as `REFUND_PENDING` until PhonePe confirms. Failures become `REFUND_FAILED` and can be retried. A retry first checks the previous attempt, so a refund is never sent twice.
- In production, PhonePe stays off unless `PHONEPE_ENV=production` **and** `PHONEPE_PRODUCTION_APPROVED=true`. Sandbox credentials are refused in production.

## Credentials and settings you will need (from the PhonePe Business Dashboard)

Never put these in code, docs, chat or tickets. Use the hosting provider's secret settings.

| Env variable | Source |
|---|---|
| `PHONEPE_CLIENT_ID` | Dashboard → Developer settings (Test Mode ON for sandbox, OFF for production) |
| `PHONEPE_CLIENT_SECRET` | Same place |
| `PHONEPE_CLIENT_VERSION` | Same place |
| `PHONEPE_CALLBACK_USERNAME` / `PHONEPE_CALLBACK_PASSWORD` | You choose them when configuring the webhook in the dashboard. Enter the same values here |
| `PHONEPE_ENV` | `sandbox` first, then `production` |
| `PUBLIC_STOREFRONT_URL` | e.g. `https://www.<your-domain>`. The customer returns to `/order-success/<orderId>` |
| `PHONEPE_ENABLED` | `true` to turn it on |
| `PHONEPE_PRODUCTION_APPROVED` | `true` only after the sandbox sign-off below |

**Dashboard webhook URL:** `https://<api-host>/api/v1/payments/phonepe/callback`. Subscribe to order completed/failed and refund completed/failed/accepted events.

## Activation steps (sandbox first)

1. Install the official SDK in `Backend/`: `npm i @phonepe-pg/pg-sdk-node`. This is a new runtime dependency and needs approval. Confirm the package name and version in PhonePe's current docs.
2. Set the sandbox variables above in a **non-production** environment.
3. Check that `GET /api/v1/payments/methods` now lists PhonePe.
4. Place sandbox orders. Verify success, failure, abandonment (wait for the 30-minute expiry), a duplicate callback, and a refund (cancel a paid order before shipping).
5. **Verify these against the live SDK. The docs left them ambiguous or did not show them:**
   - Whether `getRefundStatus` takes the **merchantRefundId** (our `CP_<orderId>_R<n>`). The provider passes merchantRefundId.
   - The exact callback `type` names (`CHECKOUT_ORDER_COMPLETED` etc.). The handler re-checks status for any non-refund type, so naming differences cannot mark an order paid by themselves.
   - The error shape for "refund not found" (`httpStatusCode` 404 is treated as not found).
   - The `expireAt` units and how `expireAfter` behaves.
6. Review the `PaymentTransaction` rows and the admin order history for each test.
7. For production: switch to production credentials, `PHONEPE_ENV=production`, `PHONEPE_PRODUCTION_APPROVED=true`, deploy, and make one small real order and refund with the owner present.

## Production readiness audit (2026-12-07)

Read-only audit of the full PhonePe path, plus one fix:

- **Fixed:** the webhook handler (`paymentController.phonepeCallback`) was the only async route not wrapped in `asyncHandler`. A database error before the dedupe record was written became an `unhandledRejection`, and `server.js` shuts the process down on that. Now it returns 500 and PhonePe retries. A new test covers this; with the old code it hangs.
- **Added tests:** a customer return and a webhook confirming the same payment at once are applied exactly once (one COMMIT, one PAID). In production mode a missing live secret hides PhonePe and keeps COD.
- **Verified, no change needed:** PAID only after the server-side `getOrderStatus` call, with amount and provider order id checks. Callbacks are verified with the SDK and deduplicated by a unique `eventKey`. Refunds are admin-only, claimed atomically and retried only after checking the previous attempt. COD flow unchanged. No secrets in source or frontend. Live keys accept `client_version=1` (production token API 200). Test keys are rejected by production (404).
- **Open risks (accepted, not changed):**
  - If PhonePe is disabled while orders are `AwaitingPayment`, the sweeper expires them without asking PhonePe, and the webhook returns 404. Don't disable PhonePe on a live server with orders awaiting payment. If you must, reconcile those orders first.
  - Render free instances sleep. A webhook during a cold start may time out. PhonePe retries, and the customer's return to the site plus the sweeper both re-check status.
  - The sandbox-in-production guard depends on Render setting `NODE_ENV=production`.

## Go-live checklist (owner-approved steps only)

1. **Code:** commit and push the PhonePe changes (`Backend/package.json`, `package-lock.json`, `controllers/paymentController.js`, tests, docs). Never commit `Backend/.env`.
2. **Render deploy:** confirm the build runs `npm install` (or `npm ci`) in `Backend/` so `@phonepe-pg/pg-sdk-node@2.0.5` is installed. Check the deploy log.
3. **PhonePe dashboard (live mode):** regenerate the live client secret (the old one was shared in chat). Configure the webhook:
   - URL: `https://charupottery.onrender.com/api/v1/payments/phonepe/callback`
   - Username / password: a new pair for production (not the sandbox pair)
   - Events: checkout order completed, checkout order failed, refund accepted, refund completed, refund failed
4. **Render environment** (Settings → Environment on the backend service):
   `NODE_ENV=production`, `PHONEPE_ENABLED=true`, `PHONEPE_ENV=production`, `PHONEPE_CLIENT_ID`, `PHONEPE_CLIENT_SECRET` (new), `PHONEPE_CLIENT_VERSION=1`, `PHONEPE_CALLBACK_USERNAME`, `PHONEPE_CALLBACK_PASSWORD`, `PUBLIC_STOREFRONT_URL=https://www.charupottery.com`, `PHONEPE_PRODUCTION_APPROVED=true`, `COD_ENABLED=true`. Check that `CLIENT_URL` / `CORS_ORIGINS` already include `https://www.charupottery.com` and `https://charupottery.com`.
5. **Smoke check:** `GET https://charupottery.onrender.com/api/v1/payments/methods` lists COD and PhonePe.
6. **One real order** (₹1–10, owner present): pay with PhonePe and confirm the order becomes `Pending` / `PAID` in admin. Then cancel it and confirm `REFUND_PENDING` → `REFUNDED`. Check the `PaymentTransaction` rows.
7. **Rollback:** set `PHONEPE_ENABLED=false` on Render (COD keeps working). First reconcile any orders still `AwaitingPayment` (see the open risks).

## Not done / out of scope until approval

- No real transactions. Only one ₹1 sandbox `pay()` + `getOrderStatus` smoke call (2026-12-07).
- Partial refunds are not supported. Refunds are full order amount only.

# MyZoneDeals API

## Local setup

Use Node 22.12 or newer and MongoDB Atlas or a replica set. Shop registration, moderation, publishing quotas and payment recording use transactions. A standalone MongoDB server cannot run them. Use a separate development database.

Run `npm ci` and `npm run dev` from myzonedeals-server. In myzonedeals-client run `npm ci` and `npm run dev`. Open http://localhost:5173. The development client proxies /myzonedeals/v1 and the older /api prefix to localhost port 5000. On startup the API seeds only missing categories and plans. Existing dealers, shops and deals remain in their collections. Existing shop owners need shop approval for new offers. Existing active deals remain discoverable until expiry. New posts are stored in listings. Review existing role values before rollout. The supported database roles are individual, shop_owner and superadmin. Back up MongoDB and test a staging copy before rollout. The previous deal, dealer and shop API routes are no longer mounted. Deploy client and server together. Existing JWT sessions require a new login.

## Configuration

Keep secrets exclusively in the server environment. Existing SECRET is a fallback for SESSION_SECRET. Use a dedicated randomly generated value of at least 32 bytes in production.

- MONGODB_URI, SESSION_SECRET, ORIGIN (comma-separated exact browser origins including scheme and port), PORT (5000 by default)
- NODE_ENV=production requires HTTPS. Set TRUST_PROXY=1 only when exactly one trusted reverse proxy terminates TLS and sets forwarding headers. Prefer a same-origin /myzonedeals/v1 proxy or same-site subdomains. For genuinely cross-site hosting CROSS_SITE=1 enables SameSite=None with Secure, but browsers may still block third-party cookies. Prefer a same-site deployment.
- GOOGLE_CLIENT_ID must match VITE_GOOGLE_CLIENT_ID. Configure the web origin in the Google OAuth console.
- BREVO_API_KEY and BREVO_SENDER enable OTP, reset, trial reminder and receipt delivery. Run one scheduling instance.
- CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET enable image uploads.
- Client production VITE_MZDSERVER_BASE_URL can be the server origin or end in /myzonedeals/v1. The client also normalises existing /api suffixes. Configure VITE_GOOGLE_MAPS_API_KEY for the locally styled JavaScript map, allowed website origins and enabled billing. Default map centre is Chennai.

## Owner setup

Use a private deployment shell. Provision a unique ADMIN_EMAIL, a strong ADMIN_PASSWORD (14 or more characters) and a random base32 ADMIN_TOTP_SECRET enrolled in your authenticator. Run `npm run admin` once against the intended database. Remove ADMIN_PASSWORD after setup. Retain ADMIN_TOTP_SECRET in the API secret store and keep a secure offline recovery copy. Public registration cannot create an admin. Use /login with the owner email and password, then enter the authenticator code. The dashboard opens at /admin.

## Razorpay

Start in test mode. Supply RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET and INVOICE_ISSUER (legal business name and address). Configure the dashboard webhook at https://your-api-host/myzonedeals/v1/razorpay/webhook with the matching webhook secret. Subscribe to subscription.authenticated, subscription.activated, subscription.charged, subscription.pending, subscription.halted, subscription.cancelled, subscription.completed and payment.refunded. Only a verified subscription.charged event with a captured INR payment for the expected amount starts a paid allowance. Customer invoices are available under /account/billing. Refunds are initiated in Razorpay and recorded via webhook. The PDF is a basic billing document. Confirm tax registration, invoice numbering and applicable GST requirements before live use.

Check a complete sandbox purchase, renewal, payment recovery, cancellation and refund before enabling live keys. Plans use monthly cycles with a maximum of 120 charges. Plan changes currently apply to new purchases. Existing subscribers cancel renewal and choose another plan after the paid period. Existing users on trial keep their original trial limits.

## Checks

Run `npm test` for an isolated MongoDB replica set, simulated mail and signed payment events. First run downloads MongoDB 8.0.12 unless a local executable is available. The client provides `npm run lint`, `npm run build` and `npm run test:responsive` (headless Microsoft Edge with mocked API responses). These checks do not validate live Google, Brevo, Cloudinary or Razorpay configuration.

## Marketplace requests

The browser page remains /explore. New requests use /myzonedeals/v1 as their base. Older /api paths remain available for previous clients and existing payment callbacks.

- GET /listings/map accepts optional west, south, east, north and zoom. Supply all four bounds together. Without bounds it returns a general listing feed.
- GET /listings/:id returns a listing. POST /listings/:id/contact and /listings/:id/report record visitor actions.
- GET /marketplace/catalog returns categories and plans.
- GET /publisher/dashboard returns the current publisher's shops, listings and account limits.
- POST /publisher/listings creates a draft. Append /:id/publish, /:id/edit or /:id/archive to manage it.
- POST /account/profile updates the current account. POST /support/requests opens a support ticket.

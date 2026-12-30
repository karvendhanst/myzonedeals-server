# MyZoneDeals API

## Local setup

Use Node 22.12 or newer and MongoDB Atlas or a replica set. Shop registration, moderation, publishing quotas and payment recording use transactions. A standalone MongoDB server cannot run them. Use a separate development database.

Run `npm ci` and `npm run dev` from myzonedeals-server. In myzonedeals-client run `npm ci` and `npm run dev`. Open http://localhost:5173. The development client proxies /myzonedeals/v1 and the older /api prefix to localhost port 5000. On startup the API seeds only missing categories and plans. Existing dealers, shops and deals remain in their collections. Existing shop owners need shop approval for new offers. Existing active deals remain discoverable until expiry. New posts are stored in listings. Review existing role values before rollout. The supported database roles are individual, shop_owner and superadmin. Back up MongoDB and test a staging copy before rollout. The previous deal, dealer and shop API routes are no longer mounted. Deploy client and server together. Existing JWT sessions require a new login.

## Configuration

Keep secrets exclusively in the server environment. Existing SECRET is a fallback for SESSION_SECRET. Use a dedicated randomly generated value of at least 32 bytes in production.

- MONGODB_URI, SESSION_SECRET, ORIGIN (comma-separated exact browser origins including scheme and port), PORT (5000 by default)
- NODE_ENV=production requires HTTPS. Set TRUST_PROXY=1 only when exactly one trusted reverse proxy terminates TLS and sets forwarding headers. Prefer a same-origin /myzonedeals/v1 proxy or same-site subdomains. For genuinely cross-site hosting CROSS_SITE=1 enables SameSite=None with Secure, but browsers may still block third-party cookies. Prefer a same-site deployment.
- GOOGLE_CLIENT_ID must match VITE_GOOGLE_CLIENT_ID. Configure the web origin in the Google OAuth console.
- BREVO_API_KEY and BREVO_SENDER enable OTP, password reset and receipt delivery.
- CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET enable image uploads.
- Client production VITE_MZDSERVER_BASE_URL can be the server origin or end in /myzonedeals/v1. The client also normalises existing /api suffixes. Configure VITE_GOOGLE_MAPS_API_KEY for the locally styled JavaScript map, allowed website origins and enabled billing. Default map centre is Chennai.

## Owner setup

Use a private deployment shell. Provision a unique ADMIN_EMAIL, a strong ADMIN_PASSWORD (14 or more characters) and a random base32 ADMIN_TOTP_SECRET enrolled in your authenticator. Run `npm run admin` once against the intended database. Remove ADMIN_PASSWORD after setup. Retain ADMIN_TOTP_SECRET in the API secret store and keep a secure offline recovery copy. Public registration cannot create an admin. Use /login with the owner email and password, then enter the authenticator code. The dashboard opens at /admin.

## Free launch

Individuals have 5 publications per month and 3 images per post. Businesses have 15 publications, 5 images and 1 shop. Admin Limits controls these defaults. Monthly and concurrent limits use the same number. The month changes at midnight IST on the first without a scheduled job. Old trial and paid counters are ignored. Usage starts at zero on rollout, and existing live posts and legacy offers count toward concurrent capacity.

Supply both start and end as YYYY-MM-DD dates in India. The end date is inclusive. There is no maximum duration. Scheduled posts count in the publication month and reserve space for their dates.

Checkout and confirmation are disabled. No Razorpay configuration is needed for a new installation. Disabling checkout does not cancel existing external renewals. If prior subscriptions exist, review them before rollout and retain existing Razorpay credentials and webhook configuration for cancellations, invoices and payment records.

## Checks

Run `npm test` for posting rules and HTTP tests with simulated database operations. The client provides `npm run lint` and `npm run build`. These checks do not validate live Google, Brevo, Cloudinary or Razorpay configuration.

## Marketplace requests

The browser page remains /explore. New requests use /myzonedeals/v1 as their base. Older /api paths remain available for previous clients and existing payment callbacks.

- GET /listings/map accepts optional west, south, east, north and zoom. Supply all four bounds together. Without bounds it returns a general listing feed.
- GET /listings/:id returns a listing. POST /listings/:id/contact and /listings/:id/report record visitor actions.
- GET /marketplace/catalog returns categories and plans.
- GET /publisher/dashboard returns the current publisher's shops, listings and account limits.
- POST /publisher/listings creates a draft. Append /:id/publish, /:id/edit or /:id/archive to manage it.
- POST /account/profile updates the current account. POST /support/requests opens a support ticket.

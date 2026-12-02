# Local marketplace checkout and verification

Workers and drivers create profiles under Local Marketplace. Vehicle owners list rentals from the same menu. The business process keeps a listing private until an admin approves its documents. The admin page lists pending submissions under seller verification. Drivers submit ID and driving licence. Vehicle listings require ID, registration and insurance. Files are encrypted at rest, private downloads require admin authentication and document access and decisions are audited.

Providers accept a dated booking before a buyer can pay. The business process saves the quoted amount and creates a MarketplaceOrder. The existing Payments process owns Razorpay order creation, confirmation and payment status. Client callbacks and provider webhooks use the existing verification paths. Payments are marked paid on capture. A pending request can be cancelled. An accepted booking can be cancelled before checkout starts. After checkout starts, payment support must handle cancellation and any refund. Confirmed provider payouts are outside this checkout integration.

The branch registers marketplace, verification and payment routes in the existing Flask deployment and uses its database. In a split deployment the routes belong to Business, Admin and Payments respectively.

Run the existing database migration before enabling the new routes. Business and Admin require the same stable `SELLER_KYC_ENCRYPTION_KEY` of at least 32 characters. To activate real checkout, use the existing payment configuration with `MARKETPLACE_CHECKOUT_ENABLED=true`, Razorpay credentials and webhook signing secret. Live keys and webhooks belong on the deployment, never in source code.

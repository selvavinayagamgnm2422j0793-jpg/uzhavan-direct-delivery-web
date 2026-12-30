# AgriMart delivery orders

The existing Partner Field dashboard now contains an AgriMart Live Orders section. It calls the main AgriMart repository's Firebase Functions in asia-south1. No Vercel environment variable or Firebase database migration is needed. The original manual delivery job tools remain intact.

Before deploying this frontend, deploy the matching Cloud Functions changes in AgriMart. See the AgriMart repository's docs/AGRIMART_DELIVERY_PORTAL.md for setup, precise deploy commands and verification results. Use the delivery admin dashboard to assign an active delivery-partner role, onboard a single record using the partner's verified email, and set a zone matching the AgriMart pickup district.

New offers refresh every 15 seconds when this page is active; optional desktop alerts require browser permission. Closed-app push is not implemented. Only after acceptance will the assigned partner see the delivery address. The customer tracks the same order on AgriMart.

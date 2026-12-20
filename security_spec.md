# Security Specification — Uzhavan Direct Delivery Management

## 1. Data Invariants
1. A `deliveryJobs/{orderId}` document is keyed strictly by the original E-Commerce `orderId` to guarantee idempotency and prevent duplicate jobs.
2. No user can self-assign `super_admin`, `delivery_admin`, `delivery_manager`, or `delivery_partner` during profile creation; new users start strictly with `role: "customer"`.
3. Only the verified bootstrapped admin (`selvavinayagam603@gmail.com` with `email_verified == true`) or an existing `super_admin`/`delivery_admin` can modify user roles, create managers/partners/zones, or delete test records.
4. `deliveryStatusHistory` and `deliveryAuditLogs` are append-only immutable records (`allow update, delete: if false;`).
5. A delivery partner can only update status transitions (`accepted`, `rejected`, `pickup_confirmed`, `out_for_delivery`, `delivered`, `failed`) on jobs where `assignedPartnerId == request.auth.uid`, and cannot alter `orderId`, `totalAmount`, `paymentEligible`, or `dropoffCustomerId`.
6. Once a `deliveryJobs` record reaches a terminal state (`delivered`), non-admin updates are strictly blocked.
7. Plaintext OTP codes are never stored in Firestore; only `otpHash` and `otpSalt` (scrypt-derived) are stored, and OTP verification uses constant-time `crypto.timingSafeEqual` on the backend.
8. Live GPS coordinates in `deliveryLocations/{partnerId}` can only be written by that authenticated `partnerId` (or an admin) with bounded latitude (`[-90, 90]`) and longitude (`[-180, 180]`).

## 2. Adversarial ("Dirty Dozen") Test Payloads
1. **Self-Privilege Escalation**: New user attempts `create /users/{uid}` with `{ role: "super_admin" }` -> **DENIED**.
2. **Email Spoofing**: Unverified token (`email_verified: false`) claims `selvavinayagam603@gmail.com` -> **DENIED**.
3. **Shadow Field Injection**: Partner updates `deliveryJobs/{id}` with extra field `{ paymentEligible: true }` -> **DENIED**.
4. **Cross-Partner Hijack**: Partner A attempts to update `deliveryJobs/{id}` assigned to Partner B -> **DENIED**.
5. **Terminal State Reopen**: Partner attempts to change `status: "delivered"` back to `"assigned"` -> **DENIED**.
6. **ID Poisoning**: Creating `deliveryJobs/{1500-char-invalid-id}` -> **DENIED**.
7. **PII Scraping**: Customer attempts `list /deliveryPartners` or `list /users` -> **DENIED**.
8. **Cross-User Location Spoof**: Partner A writes `/deliveryLocations/{partnerB}` -> **DENIED**.
9. **Immutable History Tamper**: Any user attempts `update` or `delete` on `/deliveryStatusHistory/{id}` -> **DENIED**.
10. **Audit Log Erasure**: Even `delivery_admin` attempts `delete /deliveryAuditLogs/{id}` -> **DENIED**.
11. **Oversized String Poisoning**: Creating a `deliveryJobs` doc with a 5000-character `itemsSummary` -> **DENIED**.
12. **Client Timestamp Forgery**: Creating a `deliveryJobs` doc with a backdated `createdAt` not matching `request.time` -> **DENIED**.

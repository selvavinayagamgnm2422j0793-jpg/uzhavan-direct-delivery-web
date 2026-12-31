import crypto from 'node:crypto';
import { z } from 'zod';

export interface ApiRequestLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  ip?: string;
  socket?: { remoteAddress?: string };
}

export interface ApiResponseLike {
  status(code: number): ApiResponseLike;
  json(payload: unknown): unknown;
  setHeader(name: string, value: string): unknown;
}

export interface DecodedFirebaseToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
  sub: string;
}

interface ServiceAccountCreds {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

interface DeliveryRequestMeta {
  requestId: string;
  orderId: string;
  orderNumber: string;
  sellerOrderNumber: string;
  customerId: string;
  customerName: string;
  assignedPartnerId: string | null;
  status: string;
}

interface StoredOtpChallenge {
  updateTime?: string;
  requestId: string;
  orderId: string;
  customerId: string;
  assignedPartnerId: string;
  otpHash: string;
  otpSalt: string;
  expiresAtMs: number;
  cooldownUntilMs: number;
  attempts: number;
  maxAttempts: number;
  used: boolean;
  deliveryChannel: 'email' | 'customer_session';
  maskedDestination: string;
}

export interface OtpServiceConfig {
  firebaseProjectId: string;
  firebaseDatabaseId: string;
  bootstrappedAdminEmail: string;
  otpTtlMs: number;
  otpCooldownMs: number;
  otpMaxAttempts: number;
}

const DEFAULT_CONFIG: OtpServiceConfig = {
  firebaseProjectId:
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    'tangential-yew-pdrm3',
  firebaseDatabaseId:
    process.env.FIREBASE_DATABASE_ID?.trim() ||
    process.env.VITE_FIREBASE_DATABASE_ID?.trim() ||
    'ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c',
  bootstrappedAdminEmail: 'selvavinayagam603@gmail.com',
  otpTtlMs: 10 * 60_000, // 10 minutes
  otpCooldownMs: 60_000, // 60 seconds resend cooldown
  otpMaxAttempts: 5,
};

const OTP_COLLECTION = 'deliveryOtpChallenges';
const ADMIN_ROLES = new Set(['admin', 'super_admin', 'delivery_admin', 'delivery_manager']);

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

export const otpGenerateRequestSchema = z
  .object({
    requestId: idSchema.optional(),
    orderId: idSchema.optional(),
  })
  .strict()
  .refine((d) => Boolean(d.requestId || d.orderId), {
    message: 'requestId is required.',
  });

// Explicitly `.strict()`: rejects client-supplied otpHash, otpSalt, expiresAt, or any extra field.
export const otpVerifyRequestSchema = z
  .object({
    requestId: idSchema.optional(),
    orderId: idSchema.optional(),
    otp: z.string().regex(/^\d{6}$/, 'Enter a valid 6-digit OTP code.'),
  })
  .strict()
  .refine((d) => Boolean(d.requestId || d.orderId), {
    message: 'requestId is required.',
  });

// ---- Cached Google public signing certs & Admin OAuth2 token ----
let cachedCerts: { keys: Record<string, string>; expiresAt: number } | null = null;
let cachedAdminToken: { token: string; expiresAt: number } | null = null;

function getHeaderString(req: ApiRequestLike, name: string): string {
  const lower = name.toLowerCase();
  const value = req.headers[lower] ?? req.headers[name];
  if (Array.isArray(value)) return value[0] || '';
  return typeof value === 'string' ? value : '';
}

function base64UrlToBuffer(input: string): Buffer {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function parseJsonBody(body: unknown): unknown {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body;
}

export function hashOtp(otp: string, salt: string): string {
  return crypto.scryptSync(otp, salt, 32).toString('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]+$/i.test(a) || !/^[a-f0-9]+$/i.test(b)) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return 'customer email';
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}${'*'.repeat(Math.max(2, local.length - prefix.length))}@${domain}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getServiceConfig(): OtpServiceConfig {
  return {
    firebaseProjectId:
      process.env.FIREBASE_PROJECT_ID?.trim() ||
      process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
      DEFAULT_CONFIG.firebaseProjectId,
    firebaseDatabaseId:
      process.env.FIREBASE_DATABASE_ID?.trim() ||
      process.env.VITE_FIREBASE_DATABASE_ID?.trim() ||
      DEFAULT_CONFIG.firebaseDatabaseId,
    bootstrappedAdminEmail: DEFAULT_CONFIG.bootstrappedAdminEmail,
    otpTtlMs: DEFAULT_CONFIG.otpTtlMs,
    otpCooldownMs: DEFAULT_CONFIG.otpCooldownMs,
    otpMaxAttempts: DEFAULT_CONFIG.otpMaxAttempts,
  };
}

function getServiceAccountCreds(): ServiceAccountCreds | null {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      if (parsed.client_email && parsed.private_key) {
        return {
          projectId: parsed.project_id || getServiceConfig().firebaseProjectId,
          clientEmail: parsed.client_email,
          privateKey: parsed.private_key.replace(/\\n/g, '\n'),
        };
      }
    } catch {
      console.error('[OTP] FIREBASE_SERVICE_ACCOUNT_JSON is set but could not be parsed as valid JSON.');
      return null;
    }
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (clientEmail && privateKey) {
    return {
      projectId: getServiceConfig().firebaseProjectId,
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n'),
    };
  }
  return null;
}

export function getOtpConfigStatus(): {
  firebaseProjectId: string;
  firebaseDatabaseId: string;
  otpStorageConfigured: boolean;
  otpEmailConfigured: boolean;
  missingStorageEnv: string[];
  missingEmailEnv: string[];
} {
  const cfg = getServiceConfig();
  const creds = getServiceAccountCreds();
  const missingStorageEnv: string[] = [];
  if (!creds) {
    missingStorageEnv.push('FIREBASE_SERVICE_ACCOUNT_JSON');
  }
  const missingEmailEnv: string[] = [];
  if (!process.env.RESEND_API_KEY?.trim()) {
    missingEmailEnv.push('RESEND_API_KEY');
  }
  if (!process.env.OTP_FROM_EMAIL?.trim()) {
    missingEmailEnv.push('OTP_FROM_EMAIL');
  }
  return {
    firebaseProjectId: cfg.firebaseProjectId,
    firebaseDatabaseId: cfg.firebaseDatabaseId,
    otpStorageConfigured: Boolean(creds),
    otpEmailConfigured: missingEmailEnv.length === 0,
    missingStorageEnv,
    missingEmailEnv,
  };
}

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.keys;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
  );
  if (!resp.ok) {
    throw new Error('Failed to fetch Firebase public signing certificates.');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const keys = (await resp.json()) as Record<string, string>;
  cachedCerts = { keys, expiresAt: Date.now() + Math.max(60, maxAgeSec) * 1000 };
  return keys;
}

export async function verifyFirebaseIdToken(token: string, expectedProjectId: string): Promise<DecodedFirebaseToken> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed Firebase ID token.');
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf8')) as { alg?: string; kid?: string };
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Invalid token algorithm or key ID.');

  const certs = await getFirebasePublicCerts();
  const cert = certs[header.kid];
  if (!cert) throw new Error('Signing certificate not found for token.');

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  if (!verifier.verify(cert, base64UrlToBuffer(signatureB64))) {
    throw new Error('Invalid token signature.');
  }

  const payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf8')) as DecodedFirebaseToken;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== expectedProjectId) throw new Error('Token audience mismatch.');
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) throw new Error('Token issuer mismatch.');
  if (!payload.sub || payload.sub.length > 128) throw new Error('Invalid token subject.');
  if (!payload.exp || payload.exp <= nowSec) throw new Error('Token expired.');
  if (payload.iat && payload.iat > nowSec + 300) throw new Error('Token issued in the future.');

  return { ...payload, uid: payload.sub };
}

async function getAdminAccessToken(creds: ServiceAccountCreds): Promise<string> {
  if (cachedAdminToken && Date.now() < cachedAdminToken.expiresAt) {
    return cachedAdminToken.token;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimB64 = base64UrlEncode(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${headerB64}.${claimB64}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signatureB64 = base64UrlEncode(signer.sign(creds.privateKey));
  const assertion = `${signingInput}.${signatureB64}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    console.error('[OTP] Failed to exchange Firebase service account token', {
      status: resp.status,
      detail: errText.slice(0, 160),
    });
    throw new Error('Failed to authenticate server with Firebase.');
  }
  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth token response missing access_token.');
  }
  const expiresInSec = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  cachedAdminToken = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
  };
  return data.access_token;
}

// ---- Firestore REST Helpers ----
type FsValue = {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  nullValue?: null;
  timestampValue?: string;
};

interface FsDocument {
  name?: string;
  fields?: Record<string, FsValue>;
  updateTime?: string;
}

function fsBaseUrl(cfg: OtpServiceConfig): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.firebaseProjectId)}/databases/${encodeURIComponent(cfg.firebaseDatabaseId)}/documents`;
}

function fsStr(fields: Record<string, FsValue> | undefined, key: string): string {
  return fields?.[key]?.stringValue ?? '';
}

function fsInt(fields: Record<string, FsValue> | undefined, key: string, fallback = 0): number {
  const raw = fields?.[key]?.integerValue;
  if (raw !== undefined) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }
  const dbl = fields?.[key]?.doubleValue;
  return typeof dbl === 'number' && Number.isFinite(dbl) ? Math.floor(dbl) : fallback;
}

function fsBool(fields: Record<string, FsValue> | undefined, key: string): boolean {
  return fields?.[key]?.booleanValue === true;
}

async function fsGetDoc(
  cfg: OtpServiceConfig,
  collection: string,
  docId: string,
  bearerToken: string,
): Promise<{ status: number; doc: FsDocument | null }> {
  const url = `${fsBaseUrl(cfg)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
  if (resp.status === 404) return { status: 404, doc: null };
  if (!resp.ok) return { status: resp.status, doc: null };
  return { status: 200, doc: (await resp.json()) as FsDocument };
}

async function fsPatchDoc(
  cfg: OtpServiceConfig,
  collection: string,
  docId: string,
  fields: Record<string, FsValue>,
  adminToken: string,
  options?: { updateTimePrecondition?: string },
): Promise<{ ok: boolean; status: number; doc: FsDocument | null }> {
  const params = new URLSearchParams();
  if (options?.updateTimePrecondition) {
    params.set('currentDocument.updateTime', options.updateTimePrecondition);
  }
  const qs = params.toString();
  const url = `${fsBaseUrl(cfg)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}${qs ? `?${qs}` : ''}`;
  const resp = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!resp.ok) return { ok: false, status: resp.status, doc: null };
  return { ok: true, status: 200, doc: (await resp.json()) as FsDocument };
}

function parseDeliveryRequestDoc(requestId: string, doc: FsDocument): DeliveryRequestMeta {
  const f = doc.fields;
  const assigned = fsStr(f, 'assignedPartnerId');
  return {
    requestId,
    orderId: fsStr(f, 'orderId') || requestId,
    orderNumber: fsStr(f, 'orderNumber') || fsStr(f, 'orderId') || requestId,
    sellerOrderNumber: fsStr(f, 'sellerOrderNumber') || requestId,
    customerId: fsStr(f, 'customerId'),
    customerName: fsStr(f, 'customerName') || 'Customer',
    assignedPartnerId: assigned || null,
    status: fsStr(f, 'status'),
  };
}

function parseOtpChallengeDoc(doc: FsDocument): StoredOtpChallenge | null {
  const f = doc.fields;
  const otpHash = fsStr(f, 'otpHash');
  const otpSalt = fsStr(f, 'otpSalt');
  if (!otpHash || !otpSalt) return null;
  const channel = fsStr(f, 'deliveryChannel') === 'customer_session' ? 'customer_session' : 'email';
  return {
    updateTime: doc.updateTime,
    requestId: fsStr(f, 'requestId'),
    orderId: fsStr(f, 'orderId'),
    customerId: fsStr(f, 'customerId'),
    assignedPartnerId: fsStr(f, 'assignedPartnerId'),
    otpHash,
    otpSalt,
    expiresAtMs: fsInt(f, 'expiresAtMs'),
    cooldownUntilMs: fsInt(f, 'cooldownUntilMs'),
    attempts: fsInt(f, 'attempts'),
    maxAttempts: fsInt(f, 'maxAttempts', 5),
    used: fsBool(f, 'used'),
    deliveryChannel: channel,
    maskedDestination: fsStr(f, 'maskedDestination'),
  };
}

function isUserDocActive(doc: FsDocument | null): boolean {
  if (!doc?.fields) return false;
  const f = doc.fields;
  if (f.active?.booleanValue === false) return false;
  if (f.isActive?.booleanValue === false) return false;
  if (f.blocked?.booleanValue === true) return false;
  if (f.isBlocked?.booleanValue === true) return false;
  if (f.suspended?.booleanValue === true) return false;
  if (f.disabled?.booleanValue === true) return false;
  const status = fsStr(f, 'status').toLowerCase();
  if (['blocked', 'suspended', 'disabled', 'inactive'].includes(status)) return false;
  return true;
}

async function sendCustomerOtpEmail(payload: {
  toEmail: string;
  customerName: string;
  orderNumber: string;
  sellerOrderNumber: string;
  otp: string;
  expiresMinutes: number;
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail = process.env.OTP_FROM_EMAIL?.trim();
  if (!apiKey || !fromEmail) return false;

  const safeName = escapeHtml(payload.customerName);
  const safeOrder = escapeHtml(payload.orderNumber);
  const safeShipment = escapeHtml(payload.sellerOrderNumber);
  const safeOtp = escapeHtml(payload.otp);

  const html = [
    `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111816;">`,
    `<h2 style="margin:0 0 12px;font-size:18px;color:#1B5E3F;">Your Uzhavan Direct Delivery OTP</h2>`,
    `<p style="margin:0 0 12px;font-size:14px;line-height:1.5;">Hello ${safeName},</p>`,
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Share this one-time code with your delivery partner only when your order (<strong>${safeOrder}</strong> / ${safeShipment}) arrives:</p>`,
    `<div style="font-family:monospace;font-size:28px;font-weight:700;letter-spacing:6px;background:#EAF3EE;color:#144930;padding:14px 20px;border-radius:10px;text-align:center;">${safeOtp}</div>`,
    `<p style="margin:16px 0 0;font-size:12px;color:#52605B;">This code expires in ${payload.expiresMinutes} minutes and can only be used once. Do not share it before handover.</p>`,
    `</div>`,
  ].join('');

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [payload.toEmail],
      subject: `Delivery OTP for order ${payload.orderNumber}`,
      html,
    }),
  });
  if (!resp.ok) {
    console.error('[OTP] Customer email provider returned non-OK status', { status: resp.status });
    return false;
  }
  return true;
}

async function authenticateRequest(
  req: ApiRequestLike,
  res: ApiResponseLike,
  cfg: OtpServiceConfig,
): Promise<{ auth: DecodedFirebaseToken; idToken: string } | null> {
  const header = getHeaderString(req, 'authorization');
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required. Please sign in and retry.',
      code: 'AUTH_REQUIRED',
    });
    return null;
  }
  const idToken = header.slice(7).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    return null;
  }
  try {
    const auth = await verifyFirebaseIdToken(idToken, cfg.firebaseProjectId);
    if (auth.email_verified !== true) {
      res.status(403).json({
        error: 'Verify your email address before generating or verifying delivery OTP codes.',
        code: 'EMAIL_NOT_VERIFIED',
      });
      return null;
    }
    return { auth, idToken };
  } catch (err) {
    console.warn('[OTP] Firebase ID token rejected', {
      reason: err instanceof Error ? err.message : 'unknown',
    });
    res.status(401).json({
      error: 'Your login session expired or is invalid. Please sign in again.',
      code: 'INVALID_AUTH_TOKEN',
    });
    return null;
  }
}

export async function handleOtpGenerate(req: ApiRequestLike, res: ApiResponseLike): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed. Use POST.', code: 'METHOD_NOT_ALLOWED' });
    return;
  }

  const cfg = getServiceConfig();
  const authed = await authenticateRequest(req, res, cfg);
  if (!authed) return;
  const { auth, idToken } = authed;

  const parsed = otpGenerateRequestSchema.safeParse(parseJsonBody(req.body));
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid delivery request ID for OTP generation.',
      code: 'INVALID_REQUEST_ID',
    });
    return;
  }
  const requestId = (parsed.data.requestId || parsed.data.orderId) as string;

  // Fail closed when server-side persistent OTP storage is not configured (never fall back to insecure memory or client hashes).
  const creds = getServiceAccountCreds();
  if (!creds) {
    console.error('[OTP] Generate blocked: missing FIREBASE_SERVICE_ACCOUNT_JSON on server.');
    res.status(503).json({
      error:
        'OTP service is not configured on this server yet. Add FIREBASE_SERVICE_ACCOUNT_JSON (and RESEND_API_KEY + OTP_FROM_EMAIL for customer email delivery) in Vercel Environment Variables and redeploy.',
      code: 'OTP_STORAGE_NOT_CONFIGURED',
      missingEnv: ['FIREBASE_SERVICE_ACCOUNT_JSON'],
    });
    return;
  }

  let adminToken: string;
  try {
    adminToken = await getAdminAccessToken(creds);
  } catch {
    res.status(503).json({
      error: 'Unable to authenticate with Firebase from the server. Check FIREBASE_SERVICE_ACCOUNT_JSON.',
      code: 'FIREBASE_ADMIN_AUTH_FAILED',
    });
    return;
  }

  // Authoritative read of delivery request, caller user doc, and partner doc.
  const [reqRead, callerRead, partnerRead] = await Promise.all([
    fsGetDoc(cfg, 'deliveryRequests', requestId, adminToken),
    fsGetDoc(cfg, 'users', auth.uid, adminToken),
    fsGetDoc(cfg, 'deliveryPartners', auth.uid, adminToken),
  ]);

  if (reqRead.status !== 200 || !reqRead.doc) {
    res.status(404).json({ error: 'Delivery request not found.', code: 'REQUEST_NOT_FOUND' });
    return;
  }

  // Verify active caller account (customer role is preserved for delivery partners).
  if (!isUserDocActive(callerRead.doc)) {
    res.status(403).json({ error: 'Your account is not active.', code: 'ACCOUNT_INACTIVE' });
    return;
  }

  const reqMeta = parseDeliveryRequestDoc(requestId, reqRead.doc);
  const callerRole = fsStr(callerRead.doc?.fields, 'role');
  const isAdmin =
    auth.email?.toLowerCase() === cfg.bootstrappedAdminEmail || ADMIN_ROLES.has(callerRole);
  const isCustomer = Boolean(reqMeta.customerId && reqMeta.customerId === auth.uid);
  const isApprovedPartner = fsStr(partnerRead.doc?.fields, 'verificationStatus') === 'approved';
  const isAssignedPartner = Boolean(reqMeta.assignedPartnerId && reqMeta.assignedPartnerId === auth.uid);

  if (!isAdmin && !isCustomer && !(isApprovedPartner && isAssignedPartner)) {
    res.status(403).json({
      error: 'Only the assigned approved delivery partner, the order customer, or an admin can request an OTP.',
      code: 'FORBIDDEN',
    });
    return;
  }

  if (reqMeta.status !== 'out_for_delivery') {
    res.status(409).json({
      error: 'Delivery OTP can only be generated when the order is out for delivery.',
      code: 'INVALID_STATUS_FOR_OTP',
      currentStatus: reqMeta.status,
    });
    return;
  }

  if (!reqMeta.customerId) {
    res.status(422).json({
      error: 'Order is missing a customer ID for OTP delivery.',
      code: 'MISSING_CUSTOMER_ID',
    });
    return;
  }

  // Enforce resend cooldown via persistent Firestore challenge doc.
  const existingRead = await fsGetDoc(cfg, OTP_COLLECTION, requestId, adminToken);
  const existing = existingRead.doc ? parseOtpChallengeDoc(existingRead.doc) : null;
  const nowMs = Date.now();
  if (existing && !existing.used && existing.cooldownUntilMs > nowMs) {
    const retryAfterSeconds = Math.ceil((existing.cooldownUntilMs - nowMs) / 1000);
    res.status(429).json({
      error: `Please wait ${retryAfterSeconds}s before requesting another OTP.`,
      code: 'OTP_COOLDOWN',
      retryAfterSeconds,
    });
    return;
  }

  // Generate CSPRNG 6-digit OTP and scrypt hash on the server.
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpSalt = crypto.randomBytes(16).toString('hex');
  const otpHash = hashOtp(otp, otpSalt);
  const expiresAtMs = nowMs + cfg.otpTtlMs;
  const cooldownUntilMs = nowMs + cfg.otpCooldownMs;
  const expiresMinutes = Math.round(cfg.otpTtlMs / 60_000);

  // Determine customer-only delivery channel. Never send the raw OTP to the delivery partner.
  const emailConfigured = Boolean(process.env.RESEND_API_KEY?.trim() && process.env.OTP_FROM_EMAIL?.trim());
  let deliveryChannel: 'email' | 'customer_session' = 'email';
  let maskedDestination = 'customer email';

  if (!emailConfigured) {
    if (isCustomer) {
      // Authenticated customer viewing their own OTP directly (never exposed to partner/admin).
      deliveryChannel = 'customer_session';
      maskedDestination = auth.email ? maskEmail(auth.email) : 'your account';
    } else {
      const missingEnv: string[] = [];
      if (!process.env.RESEND_API_KEY?.trim()) missingEnv.push('RESEND_API_KEY');
      if (!process.env.OTP_FROM_EMAIL?.trim()) missingEnv.push('OTP_FROM_EMAIL');
      console.error('[OTP] Generate blocked: email delivery provider not configured for partner-triggered OTP.', {
        missingEnv,
      });
      res.status(503).json({
        error:
          'Customer OTP email delivery is not configured yet. Configure RESEND_API_KEY and OTP_FROM_EMAIL in Vercel Environment Variables so the code is sent only to the customer (never exposed to the delivery partner).',
        code: 'OTP_DELIVERY_NOT_CONFIGURED',
        missingEnv,
      });
      return;
    }
  } else {
    const customerDoc = await fsGetDoc(cfg, 'users', reqMeta.customerId, adminToken);
    const customerEmail = fsStr(customerDoc.doc?.fields, 'email').trim();
    if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      res.status(422).json({
        error: 'Customer does not have a valid registered email address for OTP delivery.',
        code: 'CUSTOMER_EMAIL_MISSING',
      });
      return;
    }
    const sent = await sendCustomerOtpEmail({
      toEmail: customerEmail,
      customerName: reqMeta.customerName,
      orderNumber: reqMeta.orderNumber,
      sellerOrderNumber: reqMeta.sellerOrderNumber,
      otp,
      expiresMinutes,
    });
    if (!sent) {
      res.status(502).json({
        error: 'Failed to deliver OTP email to the customer. Please try again shortly.',
        code: 'OTP_DELIVERY_FAILED',
      });
      return;
    }
    maskedDestination = maskEmail(customerEmail);
  }

  // Persist ONLY the salted scrypt hash in server-only collection (no raw OTP stored).
  const nowIso = new Date(nowMs).toISOString();
  const saveRes = await fsPatchDoc(
    cfg,
    OTP_COLLECTION,
    requestId,
    {
      requestId: { stringValue: requestId },
      orderId: { stringValue: reqMeta.orderId },
      customerId: { stringValue: reqMeta.customerId },
      assignedPartnerId: { stringValue: reqMeta.assignedPartnerId || '' },
      otpHash: { stringValue: otpHash },
      otpSalt: { stringValue: otpSalt },
      expiresAtMs: { integerValue: String(expiresAtMs) },
      cooldownUntilMs: { integerValue: String(cooldownUntilMs) },
      attempts: { integerValue: '0' },
      maxAttempts: { integerValue: String(cfg.otpMaxAttempts) },
      used: { booleanValue: false },
      deliveryChannel: { stringValue: deliveryChannel },
      maskedDestination: { stringValue: maskedDestination },
      createdBy: { stringValue: auth.uid },
      createdAt: { timestampValue: nowIso },
      updatedAt: { timestampValue: nowIso },
    },
    adminToken,
  );

  if (!saveRes.ok) {
    console.error('[OTP] Failed to persist OTP challenge to Firestore', {
      status: saveRes.status,
      requestId,
    });
    res.status(502).json({
      error: 'Unable to save OTP challenge securely. Please try again.',
      code: 'OTP_STORAGE_WRITE_FAILED',
    });
    return;
  }

  // Never include otpHash, otpSalt, or raw OTP for non-customer callers.
  const baseResponse: Record<string, unknown> = {
    ok: true,
    requestId,
    orderId: reqMeta.orderId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    deliveryChannel,
    maskedDestination,
    message:
      deliveryChannel === 'customer_session'
        ? 'Your one-time delivery code is ready. Share it only when your order arrives.'
        : `One-time delivery code sent to the customer (${maskedDestination}). Ask the customer for the 6-digit code at handover.`,
  };
  if (deliveryChannel === 'customer_session' && isCustomer) {
    baseResponse.customerOtp = otp;
  }
  void idToken;
  res.status(200).json(baseResponse);
}

export async function handleOtpVerify(req: ApiRequestLike, res: ApiResponseLike): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed. Use POST.', code: 'METHOD_NOT_ALLOWED' });
    return;
  }

  const cfg = getServiceConfig();
  const authed = await authenticateRequest(req, res, cfg);
  if (!authed) return;
  const { auth } = authed;

  const parsed = otpVerifyRequestSchema.safeParse(parseJsonBody(req.body));
  if (!parsed.success) {
    res.status(400).json({
      verified: false,
      error: 'Enter a valid 6-digit OTP code. Client-supplied hashes are not accepted.',
      code: 'INVALID_VERIFY_PAYLOAD',
    });
    return;
  }
  const requestId = (parsed.data.requestId || parsed.data.orderId) as string;
  const submittedOtp = parsed.data.otp;

  const creds = getServiceAccountCreds();
  if (!creds) {
    console.error('[OTP] Verify blocked: missing FIREBASE_SERVICE_ACCOUNT_JSON on server.');
    res.status(503).json({
      verified: false,
      error:
        'OTP verification requires server-side Firebase credentials (FIREBASE_SERVICE_ACCOUNT_JSON) in Vercel Environment Variables.',
      code: 'OTP_STORAGE_NOT_CONFIGURED',
      missingEnv: ['FIREBASE_SERVICE_ACCOUNT_JSON'],
    });
    return;
  }

  let adminToken: string;
  try {
    adminToken = await getAdminAccessToken(creds);
  } catch {
    res.status(503).json({
      verified: false,
      error: 'Unable to authenticate with Firebase from the server.',
      code: 'FIREBASE_ADMIN_AUTH_FAILED',
    });
    return;
  }

  const [reqRead, callerRead, partnerRead, challengeRead] = await Promise.all([
    fsGetDoc(cfg, 'deliveryRequests', requestId, adminToken),
    fsGetDoc(cfg, 'users', auth.uid, adminToken),
    fsGetDoc(cfg, 'deliveryPartners', auth.uid, adminToken),
    fsGetDoc(cfg, OTP_COLLECTION, requestId, adminToken),
  ]);

  if (reqRead.status !== 200 || !reqRead.doc) {
    res.status(404).json({ verified: false, error: 'Delivery request not found.', code: 'REQUEST_NOT_FOUND' });
    return;
  }

  if (!isUserDocActive(callerRead.doc)) {
    res.status(403).json({ verified: false, error: 'Your account is not active.', code: 'ACCOUNT_INACTIVE' });
    return;
  }

  const reqMeta = parseDeliveryRequestDoc(requestId, reqRead.doc);
  const callerRole = fsStr(callerRead.doc?.fields, 'role');
  const isAdmin =
    auth.email?.toLowerCase() === cfg.bootstrappedAdminEmail || ADMIN_ROLES.has(callerRole);
  const isApprovedPartner = fsStr(partnerRead.doc?.fields, 'verificationStatus') === 'approved';
  const isAssignedPartner = Boolean(reqMeta.assignedPartnerId && reqMeta.assignedPartnerId === auth.uid);

  if (!isAdmin && !(isApprovedPartner && isAssignedPartner)) {
    res.status(403).json({
      verified: false,
      error: 'Only the assigned approved delivery partner or an admin can verify handover OTP.',
      code: 'FORBIDDEN',
    });
    return;
  }

  if (reqMeta.status !== 'out_for_delivery') {
    res.status(409).json({
      verified: false,
      error: 'OTP can only be verified when the shipment is out for delivery.',
      code: 'INVALID_STATUS_FOR_OTP',
    });
    return;
  }

  const record = challengeRead.doc ? parseOtpChallengeDoc(challengeRead.doc) : null;
  if (!record || !record.updateTime) {
    res.status(404).json({
      verified: false,
      error: 'No active OTP found for this shipment. Request a new code first.',
      code: 'OTP_NOT_FOUND',
    });
    return;
  }

  if (record.used) {
    res.status(409).json({
      verified: false,
      error: 'This OTP has already been used.',
      code: 'OTP_ALREADY_USED',
    });
    return;
  }

  if (record.attempts >= record.maxAttempts) {
    res.status(429).json({
      verified: false,
      error: 'Too many failed OTP attempts. Request a new OTP code.',
      code: 'OTP_MAX_ATTEMPTS',
      attemptsRemaining: 0,
    });
    return;
  }

  if (Date.now() > record.expiresAtMs) {
    res.status(410).json({
      verified: false,
      error: 'OTP has expired. Request a new code.',
      code: 'OTP_EXPIRED',
    });
    return;
  }

  const candidateHash = hashOtp(submittedOtp, record.otpSalt);
  const nowIso = new Date().toISOString();

  if (!safeEqualHex(candidateHash, record.otpHash)) {
    const nextAttempts = record.attempts + 1;
    const patchRes = await fsPatchDoc(
      cfg,
      OTP_COLLECTION,
      requestId,
      {
        ...challengeRead.doc?.fields,
        attempts: { integerValue: String(nextAttempts) },
        updatedAt: { timestampValue: nowIso },
      },
      adminToken,
      { updateTimePrecondition: record.updateTime },
    );
    if (!patchRes.ok && patchRes.status === 412) {
      res.status(409).json({
        verified: false,
        error: 'Concurrent OTP attempt detected. Please retry.',
        code: 'OTP_CONCURRENT_ATTEMPT',
      });
      return;
    }
    const remaining = Math.max(0, record.maxAttempts - nextAttempts);
    res.status(401).json({
      verified: false,
      error: remaining === 0 ? 'Incorrect OTP code. Maximum attempts reached; request a new OTP.' : 'Incorrect OTP code.',
      code: 'OTP_MISMATCH',
      attemptsRemaining: remaining,
    });
    return;
  }

  // Mark challenge used atomically using updateTime precondition to block replay attacks.
  const markRes = await fsPatchDoc(
    cfg,
    OTP_COLLECTION,
    requestId,
    {
      ...challengeRead.doc?.fields,
      used: { booleanValue: true },
      verifiedAt: { timestampValue: nowIso },
      verifiedBy: { stringValue: auth.uid },
      updatedAt: { timestampValue: nowIso },
    },
    adminToken,
    { updateTimePrecondition: record.updateTime },
  );
  if (!markRes.ok) {
    res.status(409).json({
      verified: false,
      error: 'This OTP was already processed. Please refresh the shipment status.',
      code: 'OTP_REPLAY_BLOCKED',
    });
    return;
  }

  res.status(200).json({
    verified: true,
    requestId,
    orderId: reqMeta.orderId,
    verifiedAt: nowIso,
  });
}

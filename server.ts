import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);
app.use(
  express.json({
    limit: '256kb',
    verify: (req, _res, buf) => {
      (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  }),
);

// ---- Rate Limiter (Sliding Window, In-Memory) ----
interface RateEntry {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateEntry>();

function createRateLimiter(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.path}:${req.ip || 'unknown'}`;
    const now = Date.now();
    const existing = rateBuckets.get(key);
    if (!existing || now > existing.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (existing.count >= maxRequests) {
      res.status(429).json({
        error: 'Rate limit exceeded. Please retry shortly.',
        retryAfterSeconds: Math.ceil((existing.resetAt - now) / 1000),
      });
      return;
    }
    existing.count += 1;
    next();
  };
}

// ---- Scoped CORS for Customer Tracking Endpoint ----
const allowedOrigins = (process.env.UZHAVAN_ALLOWED_ORIGINS || 'https://uzhavan-direct-psi.vercel.app')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

function trackingCors(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (origin && (allowedOrigins.includes(origin) || origin.startsWith('http://localhost:'))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
}

// ---- OTP Hashing & Constant-Time Verification (scrypt) ----
interface OtpRecord {
  orderId: string;
  otpHash: string;
  otpSalt: string;
  expiresAt: number;
  attempts: number;
  verified: boolean;
}
const otpStore = new Map<string, OtpRecord>();

function hashOtp(otp: string, salt: string): string {
  return crypto.scryptSync(otp, salt, 32).toString('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ---- Webhook Ingestion Deduplication & Public Tracking Cache ----
interface SyncEvent {
  eventId: string;
  orderId: string;
  orderNumber: string;
  status: string;
  direction: 'inbound_order' | 'outbound_status';
  deliveryState: 'delivered' | 'queued' | 'skipped';
  timestamp: string;
  summary: string;
}

interface TrackingRecord {
  orderId: string;
  orderNumber: string;
  status: string;
  etaMinutes: number;
  zoneName: string;
  partnerName: string | null;
  partnerVehicle: string | null;
  lastLocation: { lat: number; lng: number; updatedAt: string } | null;
  updatedAt: string;
}

const processedOrderIds = new Set<string>();
const syncEvents: SyncEvent[] = [];
const trackingCache = new Map<string, TrackingRecord>();

function isSafeHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ---- Schemas ----
const otpGenerateSchema = z.object({
  orderId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
});

const otpVerifySchema = z.object({
  orderId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  otp: z.string().regex(/^\d{6}$/),
  otpHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  otpSalt: z.string().regex(/^[a-f0-9]{32}$/).optional(),
});

const trackingPublishSchema = z.object({
  orderId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  orderNumber: z.string().min(2).max(40),
  status: z.enum([
    'pending_assignment',
    'assigned',
    'accepted',
    'rejected',
    'pickup_confirmed',
    'out_for_delivery',
    'delivered',
    'failed',
  ]),
  etaMinutes: z.number().min(0).max(1440),
  zoneName: z.string().min(1).max(100),
  partnerName: z.string().max(120).nullable().optional(),
  partnerVehicle: z.string().max(48).nullable().optional(),
  lastLocation: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      updatedAt: z.string().max(64),
    })
    .nullable()
    .optional(),
});

const orderWebhookSchema = z.object({
  orderId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  orderNumber: z.string().min(2).max(40).optional(),
  paymentMethod: z.string().max(32).optional(),
  paymentStatus: z.string().max(32).optional(),
  totalAmount: z.number().nonnegative().max(10000000).optional(),
  total: z.number().nonnegative().max(10000000).optional(),
  customerName: z.string().max(120).optional(),
  customerId: z.string().max(128).optional(),
  deliveryAddress: z.string().max(260).optional(),
  shippingAddress: z.string().max(260).optional(),
  dropoffLat: z.number().min(-90).max(90).optional(),
  dropoffLng: z.number().min(-180).max(180).optional(),
  farmerName: z.string().max(120).optional(),
  pickupAddress: z.string().max(260).optional(),
  pickupLat: z.number().min(-90).max(90).optional(),
  pickupLng: z.number().min(-180).max(180).optional(),
  zoneId: z.string().max(64).optional(),
  itemsSummary: z.string().max(300).optional(),
});

// ---- API Routes ----
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'uzhavan-direct-delivery-api',
    webhookSecretConfigured: Boolean(process.env.UZHAVAN_WEBHOOK_SECRET),
    ecommerceSyncConfigured: Boolean(process.env.UZHAVAN_ECOMMERCE_SYNC_URL),
  });
});

app.post('/api/otp/generate', createRateLimiter(20, 60_000), (req: Request, res: Response) => {
  const parsed = otpGenerateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid orderId for OTP generation.' });
    return;
  }

  const { orderId } = parsed.data;
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpSalt = crypto.randomBytes(16).toString('hex');
  const otpHash = hashOtp(otp, otpSalt);
  const expiresAt = Date.now() + 15 * 60_000;

  otpStore.set(orderId, {
    orderId,
    otpHash,
    otpSalt,
    expiresAt,
    attempts: 0,
    verified: false,
  });

  // Never store plaintext OTP in Firestore; previewOtp is returned transiently for dispatch confirmation.
  res.json({
    orderId,
    otpHash,
    otpSalt,
    expiresAt: new Date(expiresAt).toISOString(),
    previewOtp: otp,
  });
});

app.post('/api/otp/verify', createRateLimiter(15, 60_000), (req: Request, res: Response) => {
  const parsed = otpVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid 6-digit OTP code.' });
    return;
  }

  const { orderId, otp, otpHash, otpSalt } = parsed.data;
  const record = otpStore.get(orderId);

  if (record) {
    if (record.attempts >= 5) {
      res.status(429).json({ verified: false, error: 'Too many failed OTP attempts. Regenerate OTP.' });
      return;
    }
    if (Date.now() > record.expiresAt) {
      res.status(410).json({ verified: false, error: 'OTP has expired. Generate a new code.' });
      return;
    }
    const candidateHash = hashOtp(otp, record.otpSalt);
    if (!safeEqualHex(candidateHash, record.otpHash)) {
      record.attempts += 1;
      res.status(401).json({
        verified: false,
        error: 'Incorrect OTP code.',
        attemptsRemaining: Math.max(0, 5 - record.attempts),
      });
      return;
    }
    record.verified = true;
    res.json({ verified: true, orderId, verifiedAt: new Date().toISOString() });
    return;
  }

  // Fallback verification against salted hash stored in Firestore (works across server restarts)
  if (otpHash && otpSalt) {
    const candidateHash = hashOtp(otp, otpSalt);
    if (safeEqualHex(candidateHash, otpHash)) {
      res.json({ verified: true, orderId, verifiedAt: new Date().toISOString() });
      return;
    }
    res.status(401).json({ verified: false, error: 'Incorrect OTP code.' });
    return;
  }

  res.status(404).json({ verified: false, error: 'No active OTP found for this order. Generate one first.' });
});

app.post('/api/webhooks/order-created', createRateLimiter(30, 60_000), (req: Request, res: Response) => {
  const secret = process.env.UZHAVAN_WEBHOOK_SECRET || '';
  const signatureHeader = String(req.headers['x-uzhavan-signature'] || '');
  const rawBody = (req as Request & { rawBody?: string }).rawBody || JSON.stringify(req.body);

  if (secret) {
    if (!signatureHeader || !/^[a-f0-9]{64}$/i.test(signatureHeader)) {
      res.status(401).json({ error: 'Missing or malformed x-uzhavan-signature header.' });
      return;
    }
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    if (!safeEqualHex(signatureHeader.toLowerCase(), expected.toLowerCase())) {
      res.status(401).json({ error: 'Invalid webhook HMAC signature.' });
      return;
    }
  }

  const parsed = orderWebhookSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid order webhook payload.', details: parsed.error.flatten() });
    return;
  }

  const raw = parsed.data;
  const orderId = raw.orderId || raw.id;
  if (!orderId) {
    res.status(400).json({ error: 'Order payload must include orderId or id.' });
    return;
  }

  if (processedOrderIds.has(orderId)) {
    res.status(200).json({ duplicate: true, orderId, message: 'Order already ingested.' });
    return;
  }

  const paymentMethod = (raw.paymentMethod || 'prepaid').toLowerCase();
  const paymentStatus = (raw.paymentStatus || 'paid').toLowerCase();
  const paymentEligible =
    paymentStatus === 'paid' ||
    paymentStatus === 'authorized' ||
    (paymentMethod === 'cod' && paymentStatus === 'pending_cod');

  if (!paymentEligible) {
    syncEvents.unshift({
      eventId: `evt-${crypto.randomBytes(4).toString('hex')}`,
      orderId,
      orderNumber: raw.orderNumber || orderId,
      status: 'payment_ineligible',
      direction: 'inbound_order',
      deliveryState: 'skipped',
      timestamp: new Date().toISOString(),
      summary: `Skipped order (${paymentMethod}/${paymentStatus}).`,
    });
    res.status(202).json({ accepted: false, orderId, reason: 'Payment not eligible for dispatch.' });
    return;
  }

  processedOrderIds.add(orderId);
  const normalized = {
    orderId,
    orderNumber: raw.orderNumber || `UD-${orderId.slice(-6).toUpperCase()}`,
    paymentMethod,
    paymentStatus,
    paymentEligible: true,
    zoneId: raw.zoneId || 'zone-chennai-central',
    pickupName: raw.farmerName || 'Partner Farm Pickup',
    pickupAddress: raw.pickupAddress || 'Poonamallee Farm Cluster, Chennai',
    pickupLat: raw.pickupLat ?? 13.0475,
    pickupLng: raw.pickupLng ?? 80.0945,
    dropoffCustomerId: raw.customerId || '',
    dropoffName: raw.customerName || 'Uzhavan Customer',
    dropoffAddress: raw.deliveryAddress || raw.shippingAddress || 'Adyar, Chennai',
    dropoffLat: raw.dropoffLat ?? 13.0067,
    dropoffLng: raw.dropoffLng ?? 80.2572,
    itemsSummary: raw.itemsSummary || 'Fresh Farm Produce Crate',
    totalAmount: raw.totalAmount ?? raw.total ?? 0,
  };

  syncEvents.unshift({
    eventId: `evt-${crypto.randomBytes(4).toString('hex')}`,
    orderId: normalized.orderId,
    orderNumber: normalized.orderNumber,
    status: 'pending_assignment',
    direction: 'inbound_order',
    deliveryState: 'delivered',
    timestamp: new Date().toISOString(),
    summary: `Normalized order from E-Commerce webhook (${normalized.paymentMethod}).`,
  });
  if (syncEvents.length > 40) syncEvents.pop();

  res.status(201).json({ accepted: true, duplicate: false, normalizedJob: normalized });
});

app.post('/api/ecommerce/sync-order-status', createRateLimiter(30, 60_000), async (req: Request, res: Response) => {
  const schema = z.object({
    orderId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    orderNumber: z.string().min(2).max(40),
    status: z.string().min(2).max(40),
    note: z.string().max(240).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid sync status payload.' });
    return;
  }

  const { orderId, orderNumber, status, note } = parsed.data;
  const syncUrl = process.env.UZHAVAN_ECOMMERCE_SYNC_URL || '';
  let deliveryState: 'delivered' | 'queued' = 'queued';

  if (syncUrl && isSafeHttpsUrl(syncUrl)) {
    try {
      const payload = JSON.stringify({ orderId, status, note, syncedAt: new Date().toISOString() });
      const secret = process.env.UZHAVAN_WEBHOOK_SECRET || '';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (secret) {
        headers['x-uzhavan-signature'] = crypto.createHmac('sha256', secret).update(payload).digest('hex');
      }
      const response = await fetch(syncUrl, { method: 'POST', headers, body: payload });
      if (response.ok) deliveryState = 'delivered';
    } catch {
      deliveryState = 'queued';
    }
  }

  const event: SyncEvent = {
    eventId: `evt-${crypto.randomBytes(4).toString('hex')}`,
    orderId,
    orderNumber,
    status,
    direction: 'outbound_status',
    deliveryState,
    timestamp: new Date().toISOString(),
    summary: note || `Status synced to ${status}.`,
  };
  syncEvents.unshift(event);
  if (syncEvents.length > 40) syncEvents.pop();

  res.json({ ok: true, event });
});

app.get('/api/ecommerce/sync-events', (_req: Request, res: Response) => {
  res.json({ events: syncEvents });
});

app.post('/api/tracking/publish', createRateLimiter(60, 60_000), (req: Request, res: Response) => {
  const parsed = trackingPublishSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tracking payload.' });
    return;
  }
  const d = parsed.data;
  const record: TrackingRecord = {
    orderId: d.orderId,
    orderNumber: d.orderNumber,
    status: d.status,
    etaMinutes: d.etaMinutes,
    zoneName: d.zoneName,
    partnerName: d.partnerName ?? null,
    partnerVehicle: d.partnerVehicle ?? null,
    lastLocation: d.lastLocation ?? null,
    updatedAt: new Date().toISOString(),
  };
  trackingCache.set(d.orderId, record);
  trackingCache.set(d.orderNumber.toUpperCase(), record);
  res.json({ ok: true });
});

app.options('/api/tracking/:orderId', trackingCors);
app.get('/api/tracking/:orderId', trackingCors, createRateLimiter(60, 60_000), (req: Request, res: Response) => {
  const rawId = String(req.params.orderId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(rawId)) {
    res.status(400).json({ error: 'Invalid order ID format.' });
    return;
  }
  const record = trackingCache.get(rawId) || trackingCache.get(rawId.toUpperCase());
  if (!record) {
    res.status(404).json({ error: 'Order tracking record not found.' });
    return;
  }
  res.json({ tracking: record });
});

app.get('/api/integration/artifacts', (_req: Request, res: Response) => {
  const readSafe = (relPath: string): string => {
    const base = path.resolve(process.cwd());
    const target = path.resolve(base, relPath);
    if (!target.startsWith(base + path.sep) || !fs.existsSync(target)) return '';
    return fs.readFileSync(target, 'utf8');
  };

  res.json({
    cloudFunctions: readSafe('functions/src/index.ts'),
    trackingWidget: readSafe('integration/CustomerTrackingWidget.tsx'),
    firestoreRules: readSafe('firestore.rules'),
    firestoreIndexes: readSafe('firestore.indexes.json'),
    vercelConfig: readSafe('vercel.json'),
  });
});

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found.' });
});

// ---- Vite Dev Middleware / Static Prod Serving ----
async function startServer() {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Uzhavan Direct Delivery server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

import { getOtpConfigStatus, type ApiRequestLike, type ApiResponseLike } from './_lib/otpService';

export default function handler(req: ApiRequestLike, res: ApiResponseLike): void {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  const otpStatus = getOtpConfigStatus();
  res.status(200).json({
    ok: true,
    service: 'uzhavan-direct-delivery-api',
    firebaseProjectId: otpStatus.firebaseProjectId,
    firebaseDatabaseId: otpStatus.firebaseDatabaseId,
    otpStorageConfigured: otpStatus.otpStorageConfigured,
    otpEmailConfigured: otpStatus.otpEmailConfigured,
    webhookSecretConfigured: Boolean(process.env.UZHAVAN_WEBHOOK_SECRET),
    ecommerceSyncConfigured: Boolean(process.env.UZHAVAN_ECOMMERCE_SYNC_URL),
  });
}

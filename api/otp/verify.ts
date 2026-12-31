import { handleOtpVerify, type ApiRequestLike, type ApiResponseLike } from '../_lib/otpService';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike): Promise<void> {
  await handleOtpVerify(req, res);
}

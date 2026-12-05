import * as crypto from 'crypto';

const WINDOW_MS = 60_000;
const VERSION = 'tq1';

function secret(): string {
  return (
    process.env.QR_SIGNING_SECRET ||
    process.env.JWT_SECRET ||
    'dev_only_ticketr_qr_secret_change_me'
  );
}

function signature(ticketId: string, window: number): string {
  return crypto
    .createHmac('sha256', secret())
    .update(`${ticketId}.${window}`)
    .digest('base64url')
    .slice(0, 32);
}

export function createDynamicQrToken(ticketId: string, now = Date.now()) {
  const window = Math.floor(now / WINDOW_MS);
  return {
    token: `${VERSION}.${ticketId}.${window}.${signature(ticketId, window)}`,
    expiresAt: new Date((window + 2) * WINDOW_MS),
    refreshAt: new Date((window + 1) * WINDOW_MS),
  };
}

export function verifyDynamicQrToken(token: string, now = Date.now()): string | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  const [, ticketId, rawWindow, provided] = parts;
  const window = Number(rawWindow);
  if (!ticketId || !Number.isFinite(window)) return null;

  const current = Math.floor(now / WINDOW_MS);
  if (window < current - 1 || window > current + 1) return null;

  const expected = signature(ticketId, window);
  try {
    const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
    return ok ? ticketId : null;
  } catch {
    return null;
  }
}

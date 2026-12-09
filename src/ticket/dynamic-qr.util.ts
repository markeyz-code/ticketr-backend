import * as crypto from 'crypto';

const WINDOW_MS = 60_000;
const LEGACY_VERSION = 'tq1';
const SEEDED_VERSION = 'tq2';

function secret(): string {
  return (
    process.env.QR_SIGNING_SECRET ||
    process.env.JWT_SECRET ||
    'dev_only_ticketr_qr_secret_change_me'
  );
}

function signature(ticketId: string, window: number, signingSecret: string): string {
  return crypto
    .createHmac('sha256', signingSecret)
    .update(`${ticketId}.${window}`)
    .digest('base64url')
    .slice(0, 32);
}

export function generateQrSeed(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function generatePassToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function createDynamicQrToken(
  ticketId: string,
  now = Date.now(),
  qrSeed?: string,
) {
  const window = Math.floor(now / WINDOW_MS);
  const version = qrSeed ? SEEDED_VERSION : LEGACY_VERSION;
  const signingSecret = qrSeed || secret();
  return {
    token: `${version}.${ticketId}.${window}.${signature(ticketId, window, signingSecret)}`,
    expiresAt: new Date((window + 2) * WINDOW_MS),
    refreshAt: new Date((window + 1) * WINDOW_MS),
  };
}

export function parseDynamicQrToken(token: string): {
  version: 'tq1' | 'tq2';
  ticketId: string;
  window: number;
  provided: string;
} | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) return null;
  const [version, ticketId, rawWindow, provided] = parts;
  if (version !== LEGACY_VERSION && version !== SEEDED_VERSION) return null;
  const window = Number(rawWindow);
  if (!ticketId || !Number.isFinite(window) || !provided) return null;
  return { version, ticketId, window, provided };
}

export function verifyDynamicQrToken(
  token: string,
  now = Date.now(),
): string | null {
  const parsed = parseDynamicQrToken(token);
  if (!parsed || parsed.version !== LEGACY_VERSION) return null;
  const current = Math.floor(now / WINDOW_MS);
  if (parsed.window < current - 1 || parsed.window > current + 1) return null;

  const expected = signature(parsed.ticketId, parsed.window, secret());
  try {
    const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parsed.provided));
    return ok ? parsed.ticketId : null;
  } catch {
    return null;
  }
}

export function verifySeededDynamicQrToken(
  token: string,
  expectedTicketId: string,
  qrSeed: string,
  now = Date.now(),
  windowTolerance = 1,
): boolean {
  const parsed = parseDynamicQrToken(token);
  if (!parsed || parsed.version !== SEEDED_VERSION || !qrSeed) return false;
  if (parsed.ticketId !== expectedTicketId) return false;

  const current = Math.floor(now / WINDOW_MS);
  if (
    parsed.window < current - windowTolerance ||
    parsed.window > current + windowTolerance
  ) {
    return false;
  }

  const expected = signature(parsed.ticketId, parsed.window, qrSeed);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parsed.provided));
  } catch {
    return false;
  }
}

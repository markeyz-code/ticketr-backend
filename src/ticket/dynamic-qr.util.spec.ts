import {
  createDynamicQrToken,
  generateQrSeed,
  verifyDynamicQrToken,
  verifySeededDynamicQrToken,
} from './dynamic-qr.util';

describe('dynamic-qr.util', () => {
  it('verifies legacy tq1 tokens within the active window', () => {
    const now = 1_700_000_000_000;
    const { token } = createDynamicQrToken('ticket-123', now);
    expect(token.startsWith('tq1.')).toBe(true);
    expect(verifyDynamicQrToken(token, now)).toBe('ticket-123');
    expect(verifyDynamicQrToken(token, now + 60_000)).toBe('ticket-123');
    expect(verifyDynamicQrToken(token, now + 180_000)).toBeNull();
  });

  it('creates and verifies seeded tq2 tokens offline with per-ticket qrSeed', () => {
    const now = 1_700_000_000_000;
    const seed = generateQrSeed();
    const otherSeed = generateQrSeed();
    const { token } = createDynamicQrToken('ticket-abc', now, seed);

    expect(token.startsWith('tq2.')).toBe(true);
    expect(verifySeededDynamicQrToken(token, 'ticket-abc', seed, now)).toBe(true);
    expect(verifySeededDynamicQrToken(token, 'ticket-abc', seed, now + 60_000)).toBe(true);
    expect(verifySeededDynamicQrToken(token, 'ticket-abc', seed, now + 180_000)).toBe(false);
    expect(verifySeededDynamicQrToken(token, 'ticket-abc', otherSeed, now)).toBe(false);
    expect(verifySeededDynamicQrToken(token, 'ticket-xyz', seed, now)).toBe(false);
  });
});

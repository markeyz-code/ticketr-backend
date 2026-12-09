/**
 * Single source of truth for how many individual passes one purchased tier unit yields.
 * Supports explicit `passesPerUnit`, legacy `isCoupleTicket`, and smart name fallback
 * (e.g. "Group of 5", "Table for 10", "VIP Pack of 4").
 */
export function resolvePassesPerUnit(
  tier: { name?: string; isCoupleTicket?: boolean; passesPerUnit?: number } | null | undefined,
): number {
  if (!tier) return 1;
  const explicit = Number(tier.passesPerUnit);
  if (Number.isFinite(explicit) && explicit >= 1) {
    return Math.min(50, Math.floor(explicit));
  }
  if (tier.isCoupleTicket) return 2;
  const match = String(tier.name || '').match(
    /(?:table|group|pack|bundle|squad)\s+(?:of|for)?\s*(\d+)/i,
  );
  if (match) return Math.min(50, Math.max(1, parseInt(match[1], 10)));
  return 1;
}

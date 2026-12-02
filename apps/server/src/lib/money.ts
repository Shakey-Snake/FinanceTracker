/** Convert a decimal dollar amount to integer cents (no -0). */
export function toCents(amount: number): number {
  return Math.round(amount * 100) || 0;
}

export function toCentsOrNull(amount: number | null | undefined): number | null {
  return amount === null || amount === undefined ? null : toCents(amount);
}

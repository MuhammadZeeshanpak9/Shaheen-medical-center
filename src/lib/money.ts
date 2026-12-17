/**
 * Pack-to-base-unit conversion and money totals.
 * Medicine prices are per base unit; a "pack" is `unitsPerPack` base units.
 */

export function packToBaseUnits(quantity: number, unitsPerPack: number, isPack: boolean): number {
  return isPack ? quantity * unitsPerPack : quantity;
}

export function lineTotal(baseUnits: number, pricePerUnit: number): number {
  return roundMoney(baseUnits * pricePerUnit);
}

export function sumTotals(amounts: number[]): number {
  return roundMoney(amounts.reduce((sum, a) => sum + a, 0));
}

/** Round to 2 decimal places, avoiding floating-point drift. */
export function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Formats a money amount with 2 decimals only when it isn't a whole number
 * (Addendum 20, item 1) — "139.50" but "140", not "140.00". Rounds first so
 * floating-point drift (e.g. 139.49999999999997) can't leak a spurious decimal.
 */
export function formatMoney(amount: number): string {
  const rounded = roundMoney(amount);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

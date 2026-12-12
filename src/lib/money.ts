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

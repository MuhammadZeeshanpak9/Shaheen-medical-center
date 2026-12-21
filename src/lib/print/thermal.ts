// Addendum 24: the BC-87AC thermal printer needs an @page size whose height
// matches the printed content, not the browser viewport. px->mm uses the
// standard CSS reference pixel (96px = 1in = 25.4mm). The trailing gap lets
// the cutter clear the last printed line without slicing through it.
export const THERMAL_CUTTER_GAP_MM = 8;

const PX_PER_MM = 96 / 25.4;

export function computeThermalHeightMm(contentHeightPx: number, gapMm: number = THERMAL_CUTTER_GAP_MM): number {
  const contentMm = Math.ceil(contentHeightPx / PX_PER_MM);
  return contentMm + Math.ceil(gapMm);
}

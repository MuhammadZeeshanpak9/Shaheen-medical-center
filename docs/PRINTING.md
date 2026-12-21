# Printing setup — Black Copper BC-87AC (80mm thermal)

This covers the thermal receipt printer setup for pharmacy's walk-in bill
and prescription printouts. **This document does not touch Supabase in any
way** — it's entirely local Windows/Chrome/printer configuration.

## 1. Driver install

Install the Black Copper BC-87AC's Windows driver from the manufacturer's
installer (USB connection, ESC/POS command set, built-in auto-cutter).
Confirm it appears in **Settings → Printers & scanners** after install and
that a test page from Windows itself prints and cuts correctly before doing
anything with the app.

## 2. Paper and print settings

- **Paper**: 80mm thermal roll. Every thermal print page (pharmacy dispense
  receipt, walk-in bill's thermal branch) is built on the shared
  `ThermalPage` component (`src/components/portal/print/ThermalPage.tsx`),
  which measures the actual rendered receipt content height on the page
  (its `scrollHeight`, converted px → mm) and injects an `@page { size: 80mm
  <content height + 8mm>mm; margin: 0; }` rule just before printing — not a
  static `auto` height. Chrome does not reliably shrink-to-fit on `auto`
  page heights, so this app computes a real millimeter height for every
  print instead. The 8mm is a fixed trailing cutter gap
  (`THERMAL_CUTTER_GAP_MM` in `src/lib/print/thermal.ts`) so the auto-cutter
  has blank paper to cut through instead of slicing the last printed line.
  In Windows' printer properties for the BC-87AC, choose a paper size named
  **"80mm roll"** / **"Receipt 80mm"** if the driver offers it, or a custom
  **80mm roll / continuous paper** size — do not pick a fixed-length sheet
  size (e.g. a fixed "80 x 297mm"), since the page height changes per
  receipt.
- **Cut after each document/page**: if the BC-87AC driver exposes a
  "Cut after each document" or "Cut after each page" option, enable it with
  a small cut-feed (just enough paper feed to clear the print head before
  cutting). Without this, some drivers wait for a buffer of multiple jobs
  before cutting, which can look like "nothing printed" after a single
  receipt.
- **Margins**: none. The injected `@page` rule already sets `margin: 0`;
  also set "Margins: None" in the browser's print dialog as a second guard
  in case a particular Chrome version still adds its own default margin on
  some paper sizes. Also turn **Headers and footers: Off** in the same
  dialog — a header/footer line adds height Chrome reserves outside the
  `@page` size calculation, which can push a one-page receipt onto a second,
  mostly-blank page.
- **Scale**: 100%. Do not let Chrome "fit to page" — the content is already
  built to the 72mm content width inside the 80mm roll (8mm total side
  margin from the printer's own mechanical constraints, not CSS), and
  scaling it down to fit a different paper size shrinks text below a
  legible size on calculation errors. In the print dialog, confirm Scale
  shows "100" (Chrome sometimes defaults to "Fit to printable area" for a
  printer it hasn't seen before — switch it to "Custom" / "100").
- **Set as default printer** on any PC that will auto-print receipts via
  `--kiosk-printing` (see section 4) — kiosk printing always goes to
  whatever printer Windows has set as default, not whatever the in-page
  format toggle says.

## 3. Chrome kiosk-printing shortcut

For pharmacy PCs where receipts should print immediately with no print
dialog, create a desktop shortcut that launches Chrome with:

```
chrome.exe --kiosk-printing
```

(Add this flag to the target of a Chrome shortcut, or wrap it in a `.bat`
file that launches Chrome with this flag and then opens the app's URL.)
With this flag, `window.print()` calls (which every print page in this app
fires automatically via its one-shot `hasAutoPrinted` guard) skip the print
dialog entirely and print straight to the default printer.

## 4. The most important thing to understand about kiosk-printing

**`--kiosk-printing` always prints silently to whichever printer is
currently set as the Windows default, regardless of which print format
(thermal or A4) the page itself is showing.** The walk-in bill print page
has a thermal layout and an A4 layout chosen by a `?format=` query param
(matching the admin's "default format" setting, with a secondary button for
the other format) — but that in-page choice has no effect on which physical
printer kiosk mode sends the job to. If a PC's Windows default printer is
the BC-87AC thermal printer, launching the **A4** format from that PC under
kiosk mode still sends A4-formatted content to the 80mm thermal printer,
producing garbled or cut-off output, not an actual A4 sheet.

Concretely:

- **A pharmacy PC whose only printer is the thermal BC-87AC**: always use
  the thermal format from that PC. Do not select A4 from a kiosk-mode
  session on this PC — even though the button exists (for reprints,
  flexibility, or testing), it will not produce a real A4 print.
- **The A4 option exists for**: (a) a reception PC whose Windows default
  printer is an actual A4-capable printer, where the A4 charges receipt and
  prescription naturally print correctly in kiosk mode too; or (b) any PC
  running the app **without** `--kiosk-printing` — in that case the normal
  Chrome print dialog appears, and the person printing can manually pick a
  different installed printer (or "Save as PDF") regardless of which format
  the page rendered.
- **If a PC genuinely needs both outputs** (e.g. test printing both formats
  during setup), either switch the Windows default printer before each
  print, or launch that PC's Chrome without `--kiosk-printing` so the print
  dialog's printer picker is available.

## 5. First test print

1. Open a walk-in bill (pharmacy role) and use the thermal "Save & Print" or
   "Reprint" button.
2. Confirm the printout is centered 72mm content on the 80mm roll with no
   visible clipping on either side.
3. Confirm there's a small trailing blank gap before the auto-cutter cuts —
   the `@page` height computed by `ThermalPage` already adds an 8mm trailing
   gap (`THERMAL_CUTTER_GAP_MM` in `src/lib/print/thermal.ts`) after the end
   of the receipt content specifically so the cutter doesn't slice through
   the last printed line; if the cutter still cuts close to text on this
   particular unit, raise that constant rather than changing anything in
   the printer's own settings.
4. Confirm the receipt actually separates from the roll cleanly (auto-cutter
   engaging) rather than needing to be torn by hand.

## 6. What to check on every new printer / PC setup

- **72mm content width**: open DevTools on the thermal print page and
  confirm no element inside the thermal wrapper exceeds `w-[72mm]` — a
  wider element here is what causes text to run off the right edge of the
  roll on some BC-87AC firmware versions that don't clip overflow.
- **Trailing space before the cutter**: see step 3 above.
- **No accidental A4-on-thermal**: see section 4 — this is the single most
  common real-world printing mistake with this hardware, not a driver or
  CSS bug.

## 7. If a long blank tail still prints

If the printer still feeds a long stretch of blank paper after the receipt
content before cutting (or doesn't cut at all), work through these in
order — all four are physical Windows/Chrome/printer settings, not
something fixable from within the app's CSS:

1. **Windows Printer Preferences for the BC-87AC**: open
   **Settings → Printers & scanners → Black Copper BC-87AC → Printer
   properties → Preferences** (or the driver's own properties dialog) and
   confirm the selected paper size is **"80mm roll"** / **"Receipt 80mm"**
   (or a custom **80mm roll / continuous** paper size), not a fixed-length
   page such as A4 or a fixed 80×297mm sheet. A fixed-length paper size
   makes Windows itself pad every print job out to that fixed length,
   regardless of what height the page's own `@page` rule requested.
2. **Enable "Cut after each document" / "Cut after each page"** in the same
   driver properties dialog, with a small cut-feed value. Some drivers
   default to batching multiple jobs before cutting, which looks like one
   long blank run after a single receipt.
3. **In the Chrome print dialog itself**, confirm: **Margins: None**,
   **Headers and footers: Off**, and **Scale: 100** (not "Fit to printable
   area" — see section 2 above). Any one of these left at its default can
   add blank space Chrome reserves outside the page's own `@page` size.
4. **Remember `--kiosk-printing` always prints to the Windows default
   printer** (section 4 above) — if a PC's Windows default is not actually
   the BC-87AC (e.g. it got reset after a Windows update, or a second
   printer was installed), kiosk-printed jobs silently go to whatever the
   new default is, which may not be sized or configured the same way.

If all four are already correct and a long blank tail still prints,
capture the exact `@page` size the browser actually used (DevTools →
Rendering → "Show rulers", or just the printed PDF's page size if saving to
PDF for comparison) against what `ThermalPage` computed, since a mismatch
there would point to a real app bug rather than a driver/Windows setting.

**Confirming this on the real printer is outside what this repository or
its automated checks can verify** — the automated check in
`scripts/check-thermal-page-size.ts` proves the browser is asked to print a
PDF page sized to the actual content (not a fixed `A4`/viewport-height
page), but it cannot confirm the BC-87AC's driver honors that page size,
cuts in the right place, or avoids the fixed-length-paper trap in point 1
above. That confirmation has to happen on the physical printer.

Nothing in this document changes or needs to touch the Supabase project —
it's entirely local printer/Chrome/Windows configuration.

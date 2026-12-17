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

- **Paper**: 80mm thermal roll (this is what the app's `@page { size: 80mm
  auto; margin: 0; }` CSS is sized for — see
  `src/app/portal/print/walkin-bill/[billId]/page.tsx`'s thermal branch and
  the pharmacy dispense receipt page for the same pattern).
- **Margins**: none. The `@page` rule already sets `margin: 0`; also set
  "Margins: None" in the browser's print dialog as a second guard in case a
  particular Chrome version still adds its own default margin on some paper
  sizes.
- **Scale**: 100%. Do not let Chrome "fit to page" — the content is already
  built to the 72mm content width inside the 80mm roll (8mm total side
  margin from the printer's own mechanical constraints, not CSS), and
  scaling it down to fit a different paper size shrinks text below a
  legible size on calculation errors.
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
   the thermal layout already reserves an 8mm trailing blank
   (`<div className="h-[8mm]" />` at the end of the receipt body) specifically
   so the cutter doesn't slice through the last printed line; if the cutter
   still cuts close to text, the physical cutter offset on this unit may
   need more than 8mm — adjust that div's height rather than the printer's
   own settings.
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

Nothing in this document changes or needs to touch the Supabase project —
it's entirely local printer/Chrome/Windows configuration.

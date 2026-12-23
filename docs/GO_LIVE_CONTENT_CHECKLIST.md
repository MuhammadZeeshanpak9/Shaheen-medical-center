# Go-live content checklist (Addendum 26)

This repo's code is ready; these are **content** items the client must
supply or confirm before the marketing site goes live. Nothing below is a
bug — each item is either a placeholder deliberately left in place pending
real content, or an unsourced claim that should be confirmed before publishing.
Developer-only notes that were visible on the page itself (not content gaps)
have already been removed as part of this cleanup — see
`docs/DEMO_CLEANUP_AUDIT.md` for those.

| Page | Element | What the client must provide |
|---|---|---|
| Home (`/`) | Hero bottom stats bar: "5+ Years of Care", "5k+ Patients Served", "6 Specialties", "24/7 Emergency Aid" (`src/app/(site)/page.tsx`, hard-coded, not in `src/lib/constants.ts`) | Confirm these four numbers are accurate (or correct ones to use), and whether "24/7 Emergency Aid" is actually offered — the rest of the site says walk-in only, daily hours, with no stated 24/7 emergency service. |
| Home (`/`) | Testimonials section — two testimonial cards (`src/lib/constants.ts`, `testimonials` array, each flagged `isPlaceholder: true`) currently read "Placeholder testimonial. Real patient quote to be provided." / "Placeholder patient name" | Real patient testimonials (quote + name, with the patient's permission to publish) — or ask to remove the testimonials section entirely if none are available yet. |
| Home (`/`) | Hero background, "about" teaser, and services section images (`/hero_main_bg.png`, `/about_doc.png`, `/services_equip.png` in `public/`) | Confirm these are real clinic/equipment photos rather than stock imagery, or supply replacements. (Not verified either way during this cleanup — only scanned for filenames/text, not reviewed visually.) |
| Team (`/team`) | Team member photos — `Dr. Umer Bin Khatab Abbasi`, `Dr. Haider Ali Abbasi`, and `Kashif Amin` have a `photo` path in `src/lib/constants.ts`; `Dr. Madiha Umer Abbasi`, `Rabiya Arooj`, `Ms. Tanawaish`, and `Ms. Minahil Satti` do not (rendered as initials only) | Photos for the four team members currently shown as initials-only, if the client wants every team member to have one. |
| All marketing pages | General | Everything else checked (clinic name, tagline, address, phone, WhatsApp number, email, hours, services list, team names/roles/bios, FAQ) already reflects real content provided earlier and needed no further action. |

## Not a content gap — already fixed in this cleanup

- The "Placeholder testimonial" label that was visibly printed above each
  testimonial card on the live page has been removed (the underlying
  placeholder *quote text* above still needs real testimonials — see the
  table above).

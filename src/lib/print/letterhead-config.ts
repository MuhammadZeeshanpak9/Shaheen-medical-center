// Addendum 15, item 6 — shared A4 letterhead content, extracted from the
// prescription print page (which had this hand-coded already) into one
// config object so the prescription, reception A4 receipt, and walk-in A4
// bill pages render identical header/footer chrome from a single source.
//
// Phone number note: the prescription page's existing hard-coded markup had
// "0333-9814850"; Addendum 15's own letterhead text spec says
// "0339-9814850". Treating the addendum's literal text as authoritative
// (it is the explicit client-provided spec for this item) and flagging the
// discrepancy here rather than silently picking one.
//
// Footer address note (Addendum 17, Part D): the client has now CONFIRMED
// app_settings.clinic_address ("Street No. 9, Main VIP Road, near
// Inayatullah Masjid, Ghouri Town, Islamabad") is the correct address,
// superseding the old literal text below from Addendum 15. A4Letterhead
// reads the address LIVE from app_settings via the `footerAddress` prop;
// this config value is kept only as the fallback for the rare case
// app_settings has no address set.
export const letterheadConfig = {
  logoSrc: "/images/logo-square.png",
  clinicName: "SHAHEEN MEDICAL CENTER",
  tagline: "We care for you",
  doctorLeft: {
    name: "DR UMER BIN KHATAB ABBASI",
    lines: ["M.B.B.S (Gold Medalist), R.M.P", "FCPS Med.", "Registrar Holy Family Hospital Rawalpindi"],
  },
  doctorRight: {
    name: "DR MADIHA UMER ABBASI",
    lines: ["M.B.B.S (Gold Medalist), R.M.P", "Family Physician", "Ex. General Physician Holy Family Hospital Rawalpindi"],
  },
  appointment: {
    label: "For Appointment",
    numbers: ["051-2158025", "0339-9814850"],
  },
  footer: {
    notValidForCourt: "NOT VALID FOR COURT",
    address: "Street No. 9, Main VIP Road, near Inayatullah Masjid, Ghouri Town, Islamabad",
  },
} as const;

import Image from "next/image";
import { letterheadConfig } from "@/lib/print/letterhead-config";

/**
 * Shared A4 header/footer chrome (Addendum 15, item 6), used by the
 * prescription, reception A4 receipt, and walk-in A4 bill print pages.
 * `showLetterhead` is driven by app_settings.print_letterhead_on_a4 — when
 * off, only `children` (the page's own body) renders, with no outer
 * letterhead chrome. Thermal (80mm) layouts never use this component.
 *
 * `footerAddress` (Addendum 17, Part D): the client confirmed app_settings'
 * seeded clinic address is the correct one, superseding letterheadConfig's
 * old literal text. Callers should pass `settings?.clinicAddress`; the
 * config's own `footer.address` is kept only as the fallback for the rare
 * case app_settings has no address set.
 */
export function A4Letterhead({
  showLetterhead,
  footerAddress,
  children,
}: {
  showLetterhead: boolean;
  footerAddress?: string;
  children: React.ReactNode;
}) {
  if (!showLetterhead) {
    return <div className="mx-auto max-w-[210mm] bg-white p-10 text-black print:p-6">{children}</div>;
  }

  return (
    <div className="mx-auto max-w-[210mm] bg-white p-10 text-black print:p-6">
      <div className="mb-1 flex items-center justify-between border-b-4 border-black pb-1">
        <div className="w-24 flex-shrink-0">
          <Image src={letterheadConfig.logoSrc} alt={letterheadConfig.clinicName} width={96} height={96} className="h-20 w-20 object-contain" />
        </div>
        <div className="flex-1 text-center">
          <h1 className="font-display text-3xl font-bold tracking-wide">{letterheadConfig.clinicName}</h1>
          <p className="text-sm italic text-black/70">{letterheadConfig.tagline}</p>
        </div>
        <div className="w-24 flex-shrink-0" />
      </div>

      <div className="mb-4 flex items-start justify-between border-b border-black pb-3 text-xs leading-snug">
        <div>
          <p className="font-bold">{letterheadConfig.doctorLeft.name}</p>
          {letterheadConfig.doctorLeft.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
        <div className="text-center">
          <p className="font-semibold">{letterheadConfig.appointment.label}</p>
          {letterheadConfig.appointment.numbers.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
        <div className="text-right">
          <p className="font-bold">{letterheadConfig.doctorRight.name}</p>
          {letterheadConfig.doctorRight.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      </div>

      {children}

      <div className="mt-10 border-t border-black pt-2 text-center text-[11px]">
        <p className="mb-1 text-left font-semibold">{letterheadConfig.footer.notValidForCourt}</p>
        <p className="italic">{footerAddress || letterheadConfig.footer.address}</p>
      </div>
    </div>
  );
}

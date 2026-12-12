import PortalButton from "./PortalButton";

export interface OpenVisitDetails {
  visitId: string;
  status: string;
  doctorId: string | null;
  createdAt: string;
}

export default function OpenVisitConflict({
  details,
  onOpenVisit,
  onCancelVisit,
  onDismiss,
}: {
  details: OpenVisitDetails;
  onOpenVisit: () => void;
  onCancelVisit: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
      <p className="font-semibold text-amber-900">This patient already has an open visit.</p>
      <p className="mt-1 text-amber-800">
        Status: {details.status} — created {new Date(details.createdAt).toLocaleString()}
      </p>
      <div className="mt-3 flex gap-2">
        <PortalButton onClick={onOpenVisit}>Open it</PortalButton>
        <PortalButton variant="danger" onClick={onCancelVisit}>
          Cancel it
        </PortalButton>
        <PortalButton variant="secondary" onClick={onDismiss}>
          Dismiss
        </PortalButton>
      </div>
    </div>
  );
}

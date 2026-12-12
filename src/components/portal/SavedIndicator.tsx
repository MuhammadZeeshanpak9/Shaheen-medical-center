export type SaveState = "idle" | "saving" | "saved" | "retrying" | "offline";

const labels: Record<SaveState, string> = {
  idle: "",
  saving: "Saving…",
  saved: "Saved",
  retrying: "Retrying…",
  offline: "Connection lost — changes are not being saved",
};

const styles: Record<SaveState, string> = {
  idle: "text-navy/40",
  saving: "text-navy/60",
  saved: "text-green-700",
  retrying: "text-amber-700",
  offline: "text-red-700",
};

export default function SavedIndicator({ state }: { state: SaveState }) {
  if (state === "idle") return null;
  return <span className={`text-xs font-medium ${styles[state]}`}>{labels[state]}</span>;
}

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useVisitNotifications } from "@/lib/use-visit-notifications";
import { isNotificationMuted, playNotificationBeep, setNotificationMuted, unlockNotificationAudio } from "@/lib/notification-sound";
import { roleHome } from "@/lib/role-home";
import type { UserProfile } from "@/lib/data/contract";

const BASE_TITLE = "Shaheen Medical Center — Staff Portal";

/**
 * Addendum 23, Stage 3.5. Mounted once per role's portal shell so it keeps
 * listening regardless of which tab/section the user is currently viewing.
 * Builds entirely on existing realtime-backed hooks (useVisitNotifications);
 * opens no subscription of its own. Never logs patient identifiers — only
 * this file's own UI ever shows a name, and nothing here calls
 * console.log/console.error.
 */
export default function VisitNotificationCenter({ user }: { user: UserProfile }) {
  const { notifications, dismiss } = useVisitNotifications(user);
  const router = useRouter();
  const [muted, setMuted] = useState(true);
  const [unlocked, setUnlocked] = useState(false);

  useEffect(() => {
    setMuted(isNotificationMuted());
  }, []);

  useEffect(() => {
    if (notifications.length > 0) playNotificationBeep();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifications.length]);

  useEffect(() => {
    const originalTitle = document.title;
    document.title = notifications.length > 0 ? `(${notifications.length}) ${BASE_TITLE}` : BASE_TITLE;
    return () => {
      document.title = originalTitle;
    };
  }, [notifications.length]);

  function handleUnlockAndToggleMute() {
    unlockNotificationAudio();
    setUnlocked(true);
    const next = !muted;
    setMuted(next);
    setNotificationMuted(next);
  }

  function handleOpen(notificationId: string) {
    dismiss(notificationId);
    router.push(roleHome[user.role]);
  }

  return (
    <>
      <button
        type="button"
        onClick={handleUnlockAndToggleMute}
        className="fixed bottom-4 left-4 z-40 rounded-full bg-navy/80 px-3 py-1.5 text-xs font-medium text-white shadow hover:bg-navy"
        title={unlocked ? (muted ? "Unmute notifications" : "Mute notifications") : "Enable notification sound"}
      >
        {muted ? "🔇 Muted" : "🔔 Sound on"}
      </button>

      <div className="fixed bottom-4 right-4 z-40 flex w-80 flex-col gap-2">
        {notifications.map((n) => (
          <div key={n.id} className="flex items-center justify-between gap-3 rounded-md border border-line bg-white p-3 shadow-lg">
            <span className="text-sm text-navy">{n.patientName}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpen(n.id)}
                aria-label={`Open visit for ${n.patientName}`}
                className="rounded bg-blue px-2 py-1 text-xs font-medium text-white hover:bg-blue/90"
              >
                Open
              </button>
              <button
                type="button"
                onClick={() => dismiss(n.id)}
                className="text-xs text-navy/50 hover:text-navy"
                aria-label="Dismiss"
              >
                ✕
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

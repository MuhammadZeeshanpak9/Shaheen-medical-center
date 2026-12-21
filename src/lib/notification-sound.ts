"use client";

const MUTE_KEY = "smc_notifications_muted";

export function isNotificationMuted(): boolean {
  if (typeof window === "undefined") return true;
  return window.localStorage.getItem(MUTE_KEY) === "1";
}

export function setNotificationMuted(muted: boolean): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
}

let audioUnlocked = false;
let audioContext: AudioContext | null = null;

/** Must be called from inside a user gesture (click) to satisfy browser autoplay policy. */
export function unlockNotificationAudio(): void {
  if (audioUnlocked || typeof window === "undefined") return;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  audioContext = new Ctor();
  audioUnlocked = true;
}

/** Short beep via Web Audio — no audio asset file needed. No-op until unlocked or when muted. */
export function playNotificationBeep(): void {
  if (!audioUnlocked || !audioContext || isNotificationMuted()) return;
  const ctx = audioContext;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.frequency.value = 880;
  gain.gain.setValueAtTime(0.0001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.2);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start();
  oscillator.stop(ctx.currentTime + 0.2);
}

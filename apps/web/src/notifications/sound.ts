/**
 * The notification sound (M1-29, FR-NOT-04): a short, soft two-note chime made with Web Audio, so
 * there is no file to load. Browsers may keep audio locked until the page was clicked once; then
 * it stays silent, which is the right failure.
 */
let context: AudioContext | null = null;

export function playNotificationSound(): void {
  const Ctor =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctor) return;
  try {
    context ??= new Ctor();
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    const now = context.currentTime;
    for (const [i, frequency] of [880, 1320].entries()) {
      const start = now + i * 0.09;
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      osc.connect(gain).connect(context.destination);
      osc.start(start);
      osc.stop(start + 0.15);
    }
  } catch {
    // No audio device, or the browser refused: stay silent.
  }
}

/** The chime as an object, so tests can replace it without real audio. */
export const notificationSound = { play: playNotificationSound };

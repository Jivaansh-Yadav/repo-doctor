/**
 * Three cues, and the rules that keep them from being noise.
 *
 * A dashboard that makes a sound has to earn it. These are the only three moments that qualify: a
 * scan finished (the thing you asked for is ready), a scan died (the thing you asked for is not
 * coming), and a scan was accepted (your click landed). Everything else in the product is a
 * navigation, and navigation is silent.
 *
 * The cues themselves are short — 340 ms, 836 ms, 940 ms — encoded at −5 to −7 dBFS peak so they sit
 * under a voice on a call, mono 96 kbps so all three together weigh 26 KB. `public/sounds/`.
 *
 * Two rules are enforced here rather than at the call site: nothing plays while the document is
 * hidden (a tab in the background is not a place for a chime), and nothing plays unless the person
 * has turned sound on, which defaults to on but persists per browser under `repo-doctor-sound`.
 */

export type Cue = "success" | "alert" | "queued";

const CUE_SRC: Record<Cue, string> = {
  success: "/sounds/scan-success.mp3",
  alert: "/sounds/scan-alert.mp3",
  queued: "/sounds/scan-queued.mp3",
};

/** Under the UI's own level: a cue should be noticed, not mixed. */
const CUE_VOLUME = 0.34;

const STORAGE_KEY = "repo-doctor-sound";

const listeners = new Set<() => void>();
const elements = new Map<Cue, HTMLAudioElement>();

function canUseAudio(): boolean {
  return typeof window !== "undefined" && typeof window.Audio === "function";
}

function readEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

let enabled = readEnabled();

export function soundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next ? "on" : "off");
  } catch {
    // Private mode: the preference holds for the session, which is the honest fallback.
  }
  if (next) primeSounds();
  for (const listener of listeners) listener();
}

export function toggleSound(): void {
  setSoundEnabled(!enabled);
}

export function subscribeSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function element(cue: Cue): HTMLAudioElement | null {
  if (!canUseAudio()) return null;
  const cached = elements.get(cue);
  if (cached !== undefined) return cached;
  const audio = new window.Audio(CUE_SRC[cue]);
  audio.preload = "auto";
  audio.volume = CUE_VOLUME;
  elements.set(cue, audio);
  return audio;
}

/**
 * Browsers only allow playback that follows a gesture, and a scan finishes long after the click.
 * Calling play() once per cue on the first gesture — silently, then rewinding — is what buys the
 * later, gesture-less call the right to make a sound. Cheap: three muted plays, then they are
 * paused again before a sample reaches the speakers.
 */
export function primeSounds(): void {
  if (!enabled) return;
  for (const cue of Object.keys(CUE_SRC) as Cue[]) {
    const audio = element(cue);
    if (audio === null) continue;
    const restore = audio.volume;
    audio.volume = 0;
    const done = () => {
      audio.pause();
      audio.currentTime = 0;
      audio.volume = restore;
    };
    const playing = audio.play();
    if (playing && typeof playing.then === "function") playing.then(done, done);
    else done();
  }
}

export function playCue(cue: Cue): void {
  if (!enabled) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  const audio = element(cue);
  if (audio === null) return;
  try {
    audio.currentTime = 0;
    void audio.play().catch(() => {
      // Autoplay refused, or the file was never fetched. A cue is a courtesy, never a requirement.
    });
  } catch {
    // Same.
  }
}

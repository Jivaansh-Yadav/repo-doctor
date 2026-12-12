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
 * One rule is enforced here rather than at the call site: nothing plays while the document is
 * hidden, because a tab in the background is not a place for a chime. There is no mute preference
 * any more — the switch that held one sat in the rail foot, where it went unnoticed until it was
 * found by accident, and every cue is the direct consequence of a click the reader made. The tab's
 * own mute is the switch, and it works while the sound is playing.
 */

export type Cue = "success" | "alert" | "queued";

const CUE_SRC: Record<Cue, string> = {
  success: "/sounds/scan-success.mp3",
  alert: "/sounds/scan-alert.mp3",
  queued: "/sounds/scan-queued.mp3",
};

/** Under the UI's own level: a cue should be noticed, not mixed. */
const CUE_VOLUME = 0.34;

const elements = new Map<Cue, HTMLAudioElement>();

function canUseAudio(): boolean {
  return typeof window !== "undefined" && typeof window.Audio === "function";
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

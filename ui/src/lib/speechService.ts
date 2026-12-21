export type SpeechService = "local" | "browser";
const KEY = "ct-speech-service";

export function speechServicePreference(): SpeechService | null {
  try { const v = localStorage.getItem(KEY); return v === "local" || v === "browser" ? v : null; } catch { return null; }
}
export function saveSpeechService(value: SpeechService) {
  try { localStorage.setItem(KEY, value); } catch { /* Optional preference. */ }
}

const INPUT_KEY = "ct-local-microphone";
export function microphonePreference() {
  try { return window.localStorage.getItem(INPUT_KEY) || ""; } catch { return ""; }
}
export function saveMicrophonePreference(id: string) {
  try {
    if (id) window.localStorage.setItem(INPUT_KEY,id);
    else window.localStorage.removeItem(INPUT_KEY);
  } catch { /* Optional preference. */ }
}

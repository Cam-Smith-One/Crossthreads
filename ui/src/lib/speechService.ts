export type SpeechService = "local" | "browser";
const KEY = "ct-speech-service";

export function speechServicePreference(): SpeechService | null {
  try { const v = localStorage.getItem(KEY); return v === "local" || v === "browser" ? v : null; } catch { return null; }
}
export function saveSpeechService(value: SpeechService) {
  try { localStorage.setItem(KEY, value); } catch { /* Optional preference. */ }
}

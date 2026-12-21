// Settings → Voices: the audio choices that used to render inside the composer
// (speech service, voice output, Pocket TTS status and preview). The composer
// only shows a one-line status with a link here.
import { useEffect, useState } from "react";
import { Volume2 } from "lucide-react";
import { localSpeechStatus } from "@/api";
import { useSpeechOutput } from "./useSpeechOutput";
import { MicrophoneTest } from "./MicrophoneTest";
import { Picker } from "./Picker";
import { Button } from "./ui/button";
import { speechServicePreference, saveSpeechService, type SpeechService } from "@/lib/speechService";

export function VoiceDeviceSettings({ desktop }: { desktop: boolean }) {
  const [notice, setNotice] = useState("");
  const output = useSpeechOutput(desktop, true, setNotice);
  const [local, setLocal] = useState<boolean | null>(null);
  const [service, setService] = useState<SpeechService | null>(() => speechServicePreference());
  const browserSpeech = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
  useEffect(() => {
    let live = true;
    if (!desktop) { setLocal(false); return; }
    localSpeechStatus().then(r => { if (live) setLocal(r.available === true); }).catch(() => { if (live) setLocal(false); });
    return () => { live = false; };
  }, [desktop]);
  const chosen: SpeechService = service === "browser" && browserSpeech ? "browser" : local ? "local" : "browser";
  return <section className="space-y-4 rounded-xl border bg-card p-5" aria-label="Voice on this device">
    <h2 className="text-lg font-semibold">Voice on this device</h2>
    <p className="text-sm text-muted-foreground">Turn voice on from the room’s composer. These choices apply to every project in this browser.</p>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="font-medium">Speech service</p><p className="text-sm text-muted-foreground">Turns what you say into text.</p></div>
      <Picker label="Speech service" value={chosen} onChange={v => { setService(v as SpeechService); saveSpeechService(v as SpeechService); }} options={[
        { value: "local", label: "On this Mac", detail: local === null ? "Checking…" : local ? "Audio stays on this computer" : "Needs the desktop app with a speech model", disabled: !local },
        { value: "browser", label: "Browser speech service", detail: browserSpeech ? "Your browser may send audio to its provider" : "Not supported in this browser", disabled: !browserSpeech },
      ]} />
    </div>
    {local && <MicrophoneTest/>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="font-medium">Voice output</p><p className="text-sm text-muted-foreground">How agent replies are read aloud.</p></div>
      <div className="flex items-center gap-2">
        <Picker label="Voice output" value={output.engine} onChange={v => output.choose(v === "pocket" ? "pocket" : "system")} options={[
          ...(desktop ? [{ value: "pocket", label: "Pocket TTS", detail: output.status === "ready" ? "On this computer, a voice per agent" : output.status === "checking" ? "Checking…" : "Not running", disabled: output.status !== "ready" }] : []),
          { value: "system", label: "System voice", detail: "speechSynthesis" in window ? "Your operating system’s voice" : "Not supported here", disabled: !("speechSynthesis" in window) },
        ]} />
        <Button type="button" size="sm" variant="outline" disabled={!output.canSpeak} onClick={() => {
          if (output.previewing) output.stop(); else output.speak("This is how your project replies will sound.", true);
        }}><Volume2 />{output.previewing ? "Stop" : "Preview"}</Button>
      </div>
    </div>
    {desktop && output.status === "unavailable" && <p className="text-sm text-muted-foreground">
      Pocket TTS isn’t running. {/Mac/i.test(navigator.platform) && <>Open <code>scripts/Start local voice.command</code> from the Crossthreads checkout, then </>}
      <button type="button" className="underline" onClick={output.refresh}>check again</button>.</p>}
    {!window.isSecureContext && <p className="text-sm text-muted-foreground">Microphone access needs the desktop app, localhost or HTTPS.</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </section>;
}

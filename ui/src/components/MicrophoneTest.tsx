import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { transcribeLocalSpeech } from "@/api";
import { captureLocalSpeech } from "@/lib/localSpeech";
import { microphonePreference, saveMicrophonePreference } from "@/lib/speechService";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/select";

export function MicrophoneTest({ onBusyChange }: { onBusyChange?: (busy: boolean) => void } = {}) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [input, setInput] = useState(microphonePreference);
  const [phase, setPhase] = useState<"idle" | "opening" | "listening" | "transcribing">("idle");
  const [level, setLevel] = useState(0);
  const [notice, setNotice] = useState("");
  const session = useRef<AbortController>();
  const stop = useRef<() => void>();

  function refreshInputs() {
    return navigator.mediaDevices?.enumerateDevices()
      .then(devices => setInputs(devices.filter(device => device.kind === "audioinput" && device.deviceId && device.deviceId !== "default")))
      .catch(() => {});
  }

  useEffect(() => {
    void refreshInputs();
    return () => session.current?.abort();
  }, []);

  async function test() {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    let timer: number | undefined;
    let peak = 0;
    setLevel(0); setNotice(""); setPhase("opening"); onBusyChange?.(true);
    try {
      const wav = await captureLocalSpeech(controller.signal, finish => {
        stop.current = finish;
        setPhase("listening");
        void refreshInputs();
        timer = window.setTimeout(finish,6000);
      }, { onLevel: value => {
        peak = Math.max(peak,value);
        setLevel(Math.min(100,Math.round(value * 2500)));
      }});
      controller.signal.throwIfAborted();
      if (peak < 0.0005) {
        setNotice("Almost no audio reached Crossthreads. Choose a different microphone, check that it’s unmuted, and try again.");
        return;
      }
      setPhase("transcribing");
      const result = await transcribeLocalSpeech(wav,controller.signal);
      if (!controller.signal.aborted) setNotice(result.text.trim() ? "Heard: " + result.text.trim() : "The microphone picked up sound, but no words were recognized. Try speaking closer to it.");
    } catch (error) {
      if (!controller.signal.aborted) setNotice("Microphone test: " + String(error).replace(/^Error:\s*/,""));
    } finally {
      window.clearTimeout(timer);
      session.current = undefined;
      stop.current = undefined;
      if (!controller.signal.aborted) {
        setPhase("idle"); setLevel(0); onBusyChange?.(false);
      }
    }
  }

  const busy = phase !== "idle";
  return <div className="space-y-2" aria-label="Microphone test">
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect aria-label="Microphone input" className="max-w-full sm:w-auto" value={input} disabled={busy || !navigator.mediaDevices} onChange={event=>{
        setInput(event.target.value); saveMicrophonePreference(event.target.value); setNotice("");
      }}>
        <option value="">System default microphone</option>
        {input && !inputs.some(device => device.deviceId === input) && <option value={input}>Previously selected microphone</option>}
        {inputs.map((device,index)=><option key={device.deviceId} value={device.deviceId}>{device.label || "Microphone " + (index + 1)}</option>)}
      </NativeSelect>
      <Button type="button" size="sm" variant="outline" disabled={!navigator.mediaDevices || (busy && phase !== "listening")}
        onClick={() => { if (phase === "listening") stop.current?.(); else void test(); }}>
        {phase === "listening" ? <><Square/>Finish test</> : <><Mic/>Test microphone</>}
      </Button>
    </div>
    {phase === "listening" && <meter className="work-pattern-meter w-full" aria-label="Microphone input level" min={0} max={100} value={level}/>}
    <p role="status" className="text-xs text-muted-foreground">
      {phase === "opening" ? "Opening microphone…" : phase === "listening" ? "Speak a short sentence." : phase === "transcribing" ? "Transcribing on this Mac…" : notice || "Record up to six seconds to check what Crossthreads hears. This test stays on this Mac."}
    </p>
  </div>;
}

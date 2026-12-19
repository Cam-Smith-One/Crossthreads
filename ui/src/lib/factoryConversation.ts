import type {FactoryRunSummary} from "../api";

export function workerConsultationOpen(run:FactoryRunSummary|undefined, now=Date.now()) {
  return Boolean(run?.voice_handoff && run.status==="running" && run.voice_phase==="worker" &&
    run.record?.worker && run.record.lead && (run.voice_until ?? 0)*1000>now);
}

export function consultationAction(text:string) {
  return /^(?:please\s+)?(?:return|go back|switch back|take me back) to (?:the |my )?lead[.!?]*$/i.test(text.trim()) ? "return" : "ask";
}

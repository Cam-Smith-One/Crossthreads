import type {FactoryRunSummary} from "../api";

export function workerConsultationOpen(run:FactoryRunSummary|undefined, now=Date.now()) {
  return Boolean(run?.voice_handoff && run.status==="running" && run.voice_phase==="worker" &&
    run.record?.worker && run.record.lead && (run.voice_until ?? 0)*1000>now);
}

export function consultationAction(text:string) {
  return /^(?:please\s+)?(?:return|go back|switch back|take me back) to (?:the |my )?lead[.!?]*$/i.test(text.trim()) ? "return" : "ask";
}

export function factoryRoleActivity(run:FactoryRunSummary) {
  const record=run.record;
  if(!record)return [];
  const stopped=run.status==="stopped";
  const reviewing=run.status==="running" && !!record.head && !workerConsultationOpen(run) && !record.verdict;
  return [
    {role:"Lead",agent:record.lead,status:record.url ? "Draft PR opened" : stopped ? "Run stopped" : record.acknowledged ? "Checks and publication" : run.voice_phase==="returning" ? "Taking back the conversation" : run.task ? "Coordinating" : "Assigning work"},
    {role:"Worker",agent:record.worker,status:workerConsultationOpen(run) ? "Available for questions" : record.head ? "Commit ready" : stopped ? "Stopped" : run.task ? "Implementing" : "Waiting for assignment"},
    {role:"Reviewer",agent:record.reviewer,status:record.verdict==="approved" ? "Approved commit" : record.verdict==="changes_requested" ? "Requested changes" : reviewing ? "Review pending" : stopped ? "Stopped" : "Waiting for review"},
  ];
}

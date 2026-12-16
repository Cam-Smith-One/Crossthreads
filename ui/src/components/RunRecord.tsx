import { ChevronRight, GitPullRequest } from "lucide-react";
import type { FactoryRecord, FactoryRunSummary } from "@/api";
import { friendlyAgentText, useProjectAgentName } from "@/lib/projectAgents";
import { AgentMark } from "./AgentMark";

export function RunRecord({room,run,record:r}:{room:string;run:FactoryRunSummary;record:FactoryRecord}) {
  const name=useProjectAgentName(room);
  const status = r.url ? "Draft PR opened" : run.status==="stopped" ? "Run stopped" :
    r.acknowledged ? "Lead collected the result" : r.verdict==="approved" ? "Review approved" :
    r.verdict==="changes_requested" ? "Changes requested" : r.head ? "Commit ready for review" : "Implementation requested";
  const who=(address:string)=><strong><AgentMark agent={address}/> {name(address)}</strong>;
  const draft=r.url && /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/i.test(r.url) ? r.url : null;
  return <details className="project-run-record">
    <summary><ChevronRight size={14}/><b>Run record</b><span>{status}</span>{r.head && <code>{r.head.slice(0,8)}</code>}</summary>
    <ol aria-label="Recorded handoffs">
      <li>{who(r.lead)} assigned the brief to {who(r.worker)}.</li>
      {r.head && <li>{who(r.worker)} produced <code title={r.head}>{r.head.slice(0,12)}</code>.
        {r.result && <p>{friendlyAgentText(r.result,name)}</p>}</li>}
      {r.verdict && <li>{who(r.reviewer)} {r.verdict==="approved" ? "approved the commit." : "requested changes."}
        {r.review_text && <p>{friendlyAgentText(r.review_text,name)}</p>}</li>}
      {r.acknowledged && <li>{who(r.lead)} collected the result and review.</li>}
      {draft && <li><a href={draft} target="_blank" rel="noreferrer"><GitPullRequest size={13}/>Open draft PR #{draft.split("/").pop()}</a>
        {r.checks.length>0 && <p>Checks before publication · {r.checks.join(" · ")}</p>}</li>}
    </ol>
  </details>;
}

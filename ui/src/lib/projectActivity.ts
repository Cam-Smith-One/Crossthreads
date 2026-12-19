type ActivityState = "step" | "waiting" | "done" | "blocked";
export interface ProjectActivity {
  title:string;
  state:ActivityState;
  task?:string;
  summary?:string;
  commit?:string;
  pull?:string;
  checks?:string[];
}

export function projectActivity(author:string, text:string, human:boolean):ProjectActivity | undefined {
  const [first,...lines]=text.trim().split("\n");
  const details=lines.join("\n").trim();
  const request=/^Review task (tk_[a-f\d]+): (.+?)\. Read the committed changes from [a-f\d]{40,64} to ([a-f\d]{40,64}) in /i.exec(first);
  if(human && request)return {title:"Requested commit review",state:"waiting",task:request[1],summary:request[2].replace(/\.$/,""),commit:request[3]};
  if(human)return;
  const assign=/^Task (tk_[a-f\d]+) for you: (.+)$/i.exec(first);
  if(assign)return {title:"Assigned implementation",state:"waiting",task:assign[1],summary:assign[2]};
  const task=/^(tk_[a-f\d]+) is (doing|done|blocked|cancelled|todo): (.+)$/i.exec(first);
  if(task){
    const phase=task[2].toLowerCase();
    const state:ActivityState=phase==="done"?"done":phase==="blocked" || phase==="cancelled"?"blocked":phase==="todo"?"waiting":"step";
    const title=({doing:"Started work",done:"Returned the result",blocked:"Reported a blocker",cancelled:"Cancelled task",todo:"Queued task"} as Record<string,string>)[phase];
    return {title,state,task:task[1],summary:details.split("\n")[0] || task[3],commit:/^Commit:? ([a-f\d]{40,64})\b/im.exec(details)?.[1]};
  }
  const review=/^(APPROVE|REQUEST_CHANGES) rv_[a-f\d]+ ([a-f\d]{40,64}) (tk_[a-f\d]+)$/i.exec(first);
  if(review){
    const approved=review[1].toUpperCase()==="APPROVE";
    return {title:approved?"Approved the commit":"Requested changes",state:approved?"done":"blocked",task:review[3],commit:review[2],summary:lines.find(line=>line.trim() && line.trim()!==first)};
  }
  const scoped=/^\[(tk_[a-f\d]+)\] (.*)$/i.exec(first);
  const body=scoped?.[2] || first, id=scoped?.[1];
  if(!/^factory-[a-f\d]{8}$/i.test(author)){
    if(id && /^Task tk_[a-f\d]+ \(.+\): done\./i.test(body))return {title:"Collected the result",state:"done",task:id,summary:details.split("\n")[0]};
    return;
  }
  if(/^Completed the independent review of ([a-f\d]{7,64})\./i.test(body)){
    const pull=/\bDraft: (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)\b/i.exec(body)?.[1];
    return {title:pull?"Opened the draft pull request":"Completed independent review",task:id,state:"done",commit:/review of ([a-f\d]+)/i.exec(body)?.[1],pull,checks:lines.find(line=>line.startsWith("Verified checks: "))?.slice(17).split(", ")};
  }
  const phase:[RegExp,string,ActivityState][]=[
    [/ is handing the implementation brief to /,"Delegation started","step"],
    [/ is implementing the brief in its own Git checkout/,"Implementation started","step"],
    [/ is reviewing commit /,"Independent review started","step"],
    [/ is collecting the task result/,"Lead collecting results","step"],
    [/^Running publication checks/,"Publication checks started","step"],
    [/^Resuming run /,"Resumed the run","step"],
    [/did not complete|did not produce|did not record|could not|requested changes|session exited|timed out|publication requires/i,"Run needs attention","blocked"],
  ];
  const match=phase.find(([pattern])=>pattern.test(body));
  return match ? {title:match[1],state:match[2],task:id,summary:body} : undefined;
}

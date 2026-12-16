// Adapted from get-bb/bb plugins/composer/src/PromptBoxInternal.tsx and
// PromptBoxActionsMenu.tsx at feac1ee3. Copyright (c) 2026 Michael Yong.
// MIT license distributed in ui/public/licenses/bb-MIT.txt.
import { useRef, type ReactNode } from "react";
import { Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export function PromptBox({editor, actions, submit, footer}: {editor:ReactNode;actions:ReactNode;submit:ReactNode;footer:ReactNode}) {
  return <div data-promptbox="" className="group/promptbox relative w-full rounded-xl border border-border bg-background room-composer-box">
    <div data-promptbox-layout="" style={{gridTemplateRows:"1fr"}}>
      <div data-promptbox-main="" className="min-h-0 transition-opacity duration-[180ms] motion-reduce:transition-none">
        <div data-promptbox-input-region="" className="relative">{editor}</div>
        <div data-promptbox-action-row="" className="room-composer-bar flex min-w-0 flex-wrap items-center gap-1">
          {actions}
          <div data-promptbox-submit-group="" className="flex shrink-0 flex-row items-center">{submit}</div>
        </div>
      </div>
    </div>
    {footer}
  </div>;
}

export type PromptAction = {label:string;icon:LucideIcon;run:()=>void;disabled?:boolean};
export function PromptBoxActionsMenu({actions,focusEditor,disabled}:{actions:PromptAction[];focusEditor:()=>void;disabled:boolean}) {
  const selectedItemRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(false);
  return <DropdownMenu modal={false} onOpenChange={open=>{openRef.current=open;if(open)selectedItemRef.current=false;}}>
    <DropdownMenuTrigger asChild><Button ref={triggerRef} type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label="Prompt actions" title="Prompt actions"><Plus/></Button></DropdownMenuTrigger>
    <DropdownMenuContent aria-label="Prompt actions" align="start" side="top" sideOffset={4} className="w-44 data-[state=closed]:animate-none"
      onCloseAutoFocus={event=>{
        event.preventDefault();
        const active=document.activeElement;
        if(openRef.current || (active && active!==document.body && !active.closest("[role=menu]") && active!==triggerRef.current))return;
        if(selectedItemRef.current)focusEditor();else triggerRef.current?.focus();
      }}>
      {actions.map(action=><DropdownMenuItem key={action.label} disabled={action.disabled} onSelect={()=>{selectedItemRef.current=true;action.run();}}>
        <action.icon className="mr-2 size-4 text-muted-foreground" aria-hidden/>{action.label}
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

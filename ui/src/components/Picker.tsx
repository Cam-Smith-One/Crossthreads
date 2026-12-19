// One popover picker for every choice in the shell (recipient, project, voice
// agent, speech service), in place of native selects. Shape follows bb's
// command-style menus: an optional filter, icon + label + detail rows, and a
// check on the current value.
import * as React from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface PickerOption {
  value: string;
  label: string;
  detail?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  /** Optional group heading shown above the first option of each group. */
  group?: string;
}

export function Picker({
  value, options, onChange, label, children, className, disabled, align = "start", side = "bottom", filter, footer,
}: {
  value: string;
  options: PickerOption[];
  onChange: (value: string) => void;
  /** Accessible name of the trigger and the list. */
  label: string;
  /** Trigger contents; defaults to the selected option. */
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  /** Show a filter box (defaults to on for more than seven options). */
  filter?: boolean;
  footer?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const listId = React.useId();
  const selected = options.find(o => o.value === value);
  const showFilter = filter ?? options.length > 7;
  const q = query.trim().toLowerCase();
  const visible = q ? options.filter(o => [o.label, o.detail, o.value].some(t => t?.toLowerCase().includes(q))) : options;
  const enabled = visible.filter(o => !o.disabled);
  React.useEffect(() => { if (!open) { setQuery(""); setActive(Math.max(0, enabled.findIndex(o => o.value === value))); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  function choose(next: string) {
    setOpen(false);
    if (next !== value) onChange(next);
  }
  function keys(e: React.KeyboardEvent) {
    if (!enabled.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive(i => (i + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(enabled[active % enabled.length].value);
    }
  }

  let lastGroup: string | undefined;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild disabled={disabled}>
      <button type="button" aria-label={label} title={label} aria-haspopup="listbox" className={cn("ct-picker-trigger", className)}>
        {children ?? <>{selected?.icon}<span className="truncate">{selected?.label ?? "Choose"}</span></>}
        <ChevronDown className="ct-picker-caret" aria-hidden />
      </button>
    </PopoverTrigger>
    <PopoverContent align={align} side={side} className="ct-picker" onKeyDown={keys}
      onOpenAutoFocus={e => { if (!showFilter) { e.preventDefault(); (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=listbox]")?.focus(); } }}>
      {showFilter && <label className="ct-picker-filter"><Search size={14} aria-hidden />
        <input autoFocus value={query} placeholder="Filter…" aria-label={"Filter " + label.toLowerCase()} aria-controls={listId}
          onChange={e => { setQuery(e.target.value); setActive(0); }} /></label>}
      <div role="listbox" id={listId} aria-label={label} tabIndex={-1} className="ct-picker-list" aria-activedescendant={enabled[active] ? listId + "-" + enabled[active].value : undefined}>
        {visible.map(o => {
          const heading = o.group && o.group !== lastGroup ? o.group : undefined;
          lastGroup = o.group;
          const isActive = enabled[active % Math.max(1, enabled.length)]?.value === o.value;
          return <React.Fragment key={o.value || "∅"}>
            {heading && <div className="ct-picker-group">{heading}</div>}
            <div role="option" id={listId + "-" + o.value} aria-selected={o.value === value} aria-disabled={o.disabled || undefined}
              data-active={isActive || undefined} className="ct-picker-option"
              onMouseDown={e => e.preventDefault()} onClick={() => !o.disabled && choose(o.value)}
              onMouseEnter={() => { const i = enabled.indexOf(o); if (i >= 0) setActive(i); }}>
              <span className="ct-picker-icon">{o.icon}</span>
              <span className="ct-picker-text"><span>{o.label}</span>{o.detail && <small>{o.detail}</small>}</span>
              {o.value === value && <Check size={14} className="ct-picker-check" aria-hidden />}
            </div>
          </React.Fragment>;
        })}
        {!visible.length && <p className="ct-picker-empty">No matches</p>}
      </div>
      {footer && <div className="ct-picker-footer" onClick={() => setOpen(false)}>{footer}</div>}
    </PopoverContent>
  </Popover>;
}

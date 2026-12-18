// Ported from get-bb/bb at feac1ee3f2bd688486932c96b30e91faefe5bd5f.
// Source: packages/shared-ui/src/{lib/ime-keyboard.ts,components/ui/question-form.tsx},
// plugins/composer/src/modifier-submit-key.ts and apps/app/src/components/promptbox/VoiceInputTextarea.tsx.
// Copyright (c) 2026 Michael Yong. MIT license: ui/public/licenses/bb-MIT.txt.
const IME_PROCESS_KEY_CODE = 229;

type CompositionState = Pick<KeyboardEvent, "isComposing" | "keyCode">;

type KeyboardEventLike =
  | (CompositionState & Pick<KeyboardEvent, "key">)
  | { key: string; nativeEvent: CompositionState };

export function isImeComposing(event: KeyboardEventLike): boolean {
  const state = "nativeEvent" in event ? event.nativeEvent : event;
  return state.isComposing || state.keyCode === IME_PROCESS_KEY_CODE;
}

export function isNonImeKey(event: KeyboardEventLike, key: string): boolean {
  return event.key === key && !isImeComposing(event);
}

export function isModifierSubmitKeyEvent(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "metaKey"
    | "ctrlKey"
    | "altKey"
    | "shiftKey"
    | "isComposing"
    | "keyCode"
  >,
): boolean {
  return (
    isNonImeKey(event, "Enter") &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

export function appendTranscript(value: string, transcript: string): string {
  return value && !/\s$/.test(value)
    ? `${value} ${transcript}`
    : `${value}${transcript}`;
}

export function autoGrowTextarea(
  element: HTMLTextAreaElement,
  minHeight: number,
  maxHeight: number,
): void {
  element.style.height = "auto";
  element.style.height = `${Math.min(
    Math.max(element.scrollHeight, minHeight),
    maxHeight,
  )}px`;
}

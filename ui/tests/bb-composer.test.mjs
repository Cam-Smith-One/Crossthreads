import test from "node:test";
import assert from "node:assert/strict";
import {appendTranscript,autoGrowTextarea,isModifierSubmitKeyEvent,isNonImeKey} from "../src/lib/bbComposer.ts";

test("composition, modified newlines and keyboard submit remain distinct", () => {
  const key={key:"Enter",metaKey:false,ctrlKey:false,shiftKey:false,altKey:false,isComposing:false,keyCode:13};
  assert.equal(isModifierSubmitKeyEvent({...key,metaKey:true}),true);
  assert.equal(isModifierSubmitKeyEvent({...key,ctrlKey:true}),true);
  for (const event of [{isComposing:true},{keyCode:229},{shiftKey:true},{altKey:true}]) {
    assert.equal(isModifierSubmitKeyEvent({...key,ctrlKey:true,...event}),false);
  }
  assert.equal(isNonImeKey({key:"Enter",nativeEvent:{keyCode:229,isComposing:false}},"Enter"),false);
});

test("voice preserves authored newlines and the shared editor grows within its pane", () => {
  assert.equal(appendTranscript("Keep this line.\n","Another line."),"Keep this line.\nAnother line.");
  assert.equal(appendTranscript("Typed brief.","Spoken detail."),"Typed brief. Spoken detail.");
  assert.equal(appendTranscript("","Spoken brief."),"Spoken brief.");
  const field={scrollHeight:18,style:{}};
  autoGrowTextarea(field,42,156);assert.equal(field.style.height,"42px");
  field.scrollHeight=220;
  autoGrowTextarea(field,42,156);assert.equal(field.style.height,"156px");
});

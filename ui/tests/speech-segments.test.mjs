import test from "node:test";
import assert from "node:assert/strict";
import {speechSegments} from "../src/lib/speechSegments.ts";

test("long Pocket turns retain words and stay within the daemon byte cap",()=>{
  const text="This is one sentence about the current project. ".repeat(120)+"界".repeat(800);
  const segments=speechSegments(text);
  assert(segments.length>2);
  assert(segments.every(segment=>Buffer.byteLength(segment)<=1200));
  assert.equal(segments.join("").replace(/\s+/g,""),text.replace(/\s+/g,""));
  assert.deepEqual(speechSegments("  "),[]);
});

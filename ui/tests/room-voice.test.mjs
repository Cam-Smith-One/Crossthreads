import assert from "node:assert/strict";
import test from "node:test";
import { parseRoomLink, isVoiceReply } from "../src/lib/roomVoice.ts";

test("voice links preserve project paths and alias punctuation", () => {
  const room = "path:/Users/cam/design?draft";
  const voice = "Lead + reviewer";
  assert.deepEqual(parseRoomLink("#/rooms/" + encodeURIComponent(room) + "?voice=" + encodeURIComponent(voice)), { room, voice });
  assert.deepEqual(parseRoomLink("#/rooms/team%2Frepo"), { room: "team/repo", voice: "" });
  assert.equal(parseRoomLink("#/rooms/%ZZ?voice=lead"), null);
});

test("voice follows the named agent and only plays room-wide or human replies", () => {
  const msg = { room: "demo", author: "architecture lead", human: false };
  const humans = [{room: "demo", author: "cam-phone", human: true}];
  assert.ok(isVoiceReply(msg, "Architecture Lead", humans));
  assert.ok(isVoiceReply({...msg, to:"cam-phone"}, "Architecture Lead", humans));
  assert.ok(isVoiceReply({...msg, to:"human"}, "Architecture Lead", humans));
  assert.equal(isVoiceReply({...msg, to:"design critic"}, "Architecture Lead", humans), false);
  assert.equal(isVoiceReply({...msg, device:"studio"}, "Architecture Lead", humans), false);
  assert.ok(isVoiceReply({...msg, device:"studio"}, "Architecture Lead@studio", humans));
});

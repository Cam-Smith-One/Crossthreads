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

test("named handoffs unwind to previous agents and explicit spoken returns do not become messages",async()=>{
  const {handoffRoute,returnVoiceTarget}=await import("../src/lib/roomVoice.ts");
  const route=["mira","ada","jules"];
  assert.deepEqual(handoffRoute(route,"ada"),["mira","ada"]);
  assert.deepEqual(handoffRoute(route,"mira"),["mira"]);
  assert.deepEqual(handoffRoute(route,"jules"),route);
  assert.equal(returnVoiceTarget("Please return to the lead.",route),"mira");
  assert.equal(returnVoiceTarget("Go back!",route),"ada");
  assert.equal(returnVoiceTarget("Go back through the failing checks",route),null);
});

test("factory composer entry preserves task and live call destinations", () => {
  const project = "#/rooms/team%2Frepo?";
  assert.deepEqual(parseRoomLink(project+"compose=factory"), {room:"team/repo",voice:"",factory:true});
  assert.deepEqual(parseRoomLink(project+"compose=factory-mic"), {room:"team/repo",voice:"",factoryMic:true});
  assert.deepEqual(parseRoomLink(project+"compose=factory-mic&task=tk_one"), {room:"team/repo",voice:"",task:"tk_one"});
  assert.deepEqual(parseRoomLink(project+"compose=factory&voice=Claude"), {room:"team/repo",voice:"Claude"});
});

test("an away task owner does not displace a callable crew member unless explicitly requested by voice",async()=>{
  const {chooseVoiceTarget}=await import("../src/lib/roomVoice.ts");
  const roster=[{name:"offline",listening:false},{name:"Ada",listening:true},{name:"Mira",listening:true}];
  assert.equal(chooseVoiceTarget(roster,"","offline","mira"),"Mira");
  assert.equal(chooseVoiceTarget(roster,"","offline"),"Ada");
  assert.equal(chooseVoiceTarget(roster,"offline","Ada"),"offline");
  assert.equal(chooseVoiceTarget(roster.slice(0,1),"","offline"),"");
  assert.equal(chooseVoiceTarget([],"","offline"),"");
});

# Crossthreads product review

## The experience worth building around

Stay with the agent you already trust. Ask Claude to own a release decision, let Codex inspect the implementation and Grok challenge the conclusion, then hear what Claude recommends. At any point, speak to a specialist directly and come back. A user should never have to remember which window contains a result.

The existing repository already has much of the machinery. Its Rust daemon owns a local index, room inboxes and a persistent crew task board. MCP, the CLI, the desktop shell and paired phones are different ways into that same system. Keeping the room as the source of truth means a spoken turn, a typed message and an agent assignment can all be inspected afterwards.

## Where the experience breaks down

| Moment | What the review found | Product decision |
| --- | --- | --- |
| First open | The release home leads with indexed threads. The live collaboration workflow sits under More on desktop. A new user can have an empty index and no obvious first action. | Put a lead brief on Home and Rooms in the main navigation. Offer a copyable brief when there is no listening agent. |
| Delegating two questions | A generic room wait can wake for unrelated traffic. A lead needs to know which question a reply resolves. | Give each handoff a persistent task ID. Let the coordinator wait for one specific result and recover that result after a timeout. |
| Talking to a specialist | A room already has named recipients. Switching among them in a flat transcript makes the return journey hard to follow. | Keep the recipient visible, give the user a return action, and keep both sides of the conversation in the room. |
| Getting interrupted | A blocked task and a request to launch an agent are actionable. Most room messages are ordinary progress. | Use those two events for opt-in foreground calls. Show the reason before the user answers. Keep launch approval a separate action on the computer. |
| Trusting availability | Indexing a tool’s old sessions says nothing about whether it can answer now. | Offer direct dispatch to listening agents. Distinguish the copyable prompt path from a brief actually sent. |
| Understanding permissions | A paired phone may be allowed to post messages while crew edits and starting a terminal remain desktop-only. | Show controls that match those individual capabilities. Keep the daemon authoritative. |

## What to build next

1. **Make a cold start feel like a warm room.** Detect the specific missing step for each supported client, connect it, perform a real inbox round trip, and show the receipt. The success measure is the time from first open to a reply from a second agent. Index counts cannot measure this.
2. **Let the lead make a decision with evidence.** When several specialists finish, group their results under the original question and let each result point to a changed file, commit or test. Show disagreements explicitly. The acceptance test is whether someone returning tomorrow can explain the choice using the room alone.
3. **Give voice its own transport.** Negotiate audio capabilities per provider, support interruption during speech and preserve the room transcript across a reconnect. Measure time from end of speech to first audible reply and test on the actual desktop and mobile builds. The current experience sends transcribed turns through the room and synthesizes replies in the browser.
4. **Deliver calls beyond an open window.** Use the native shell for background notifications with quiet hours, snooze, deduplication across devices and explicit presence. Let the user choose which agent may interrupt and for what reason. Count useful answers and unwanted interruptions separately.

## Acceptance walkthrough

Start with Claude, Codex and Grok connected to one repository room. Give Claude a goal and two distinct questions. Let the specialists answer in reverse order. Confirm each result is attached to its own handoff. Address Codex directly and return to Claude in the same transcript. Block a task with a concrete decision, enable agent calls and open the relevant room from the incoming card. Resolve it, refresh and check that it stays resolved.

Repeat with no listeners, an unavailable microphone, a read-only phone and two simultaneous requests. These are the cases that determine whether someone can trust the app with everyday work.

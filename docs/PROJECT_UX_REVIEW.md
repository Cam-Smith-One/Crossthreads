# Crossthreads project UX review

The primary journey is to open a repository, choose a task, and read or join its conversation. This review follows that journey from launch through publication.

| Surface | Friction observed | Change |
| --- | --- | --- |
| App navigation | The activity feed and project sidebar both offered routes into chats. | Projects opens first. The global sidebar lists repositories. Activity keeps the cross-project overview. |
| Project navigation | Task conversations, recorded sessions and project-wide discussion looked interchangeable. | Each project has a searchable task list. Rows show status, owner and update time. Blocked tasks and launch requests rise to the top. Project chat and recorded sessions have separate entries. |
| Project context | A short project name could hide which checkout the team was using. | Project folder lets you inspect or connect the local checkout. The daemon verifies its repository and remembers it across browsers. The factory composer separately shows its target checkout and PR base before authorization. |
| Task composer | A fresh factory run started in project chat, leaving the user to find the new thread. | Give Claude a task opens the composer. The returned run receipt identifies the task to follow, even if another run starts in the same project. |
| Agent conversation | It took several steps to reach a different agent by voice. | Named buttons and spoken handover commands switch between listening agents. Return to lead restores the first recipient. If a recipient goes away during capture, the transcript stays in the draft. |
| Recorded sessions | A past chat could be hard to place when two projects had similar names. | The session sheet identifies its working folders and links to its canonical project. |
| Smaller screens | The global drawer and active destination were difficult to follow with a keyboard. | The drawer uses modal focus management. The project task list opens separately and closes on selection. |
| Search, setup and devices | Filters, optional setup and privacy controls were difficult to identify. | Search filters have accessible names, optional setup is disclosed on demand and device-sharing controls explain what they share. |

Local CLI participants start in the connected checkout. A factory worker edits a task worktree and the reviewer checks its commit. A hosted model receives the context included in its assignment.

## Verification

On the signed-in local daemon, desktop and mobile Chrome opened the project, filtered its real tasks, displayed the checkout, and reopened the earlier task with its draft PR. A fresh one-use sign-in link restored the factory microphone composer without starting capture. A separate browser fixture exercised directed messages, switching speakers, return to lead and an agent going offline.

## Remaining points to verify with users

- Watch a first-time user dictate a real brief, confirm the destination branch and follow publication. The previously completed PR and the microphone launch check cover different runs.
- Try the task list on a project with dozens of concurrent tasks. The current live project had two completed entries. Grouping by real blockers and filtering by active work should be evaluated at that larger scale.
- Check recognition of user-chosen agent names with the user's microphone, accent and speech service. Visible handover buttons provide a second way to select the recipient.

## Follow-up verification on December 17, 2026

Tested 15 signed-in Chrome routes at 390, 1079 and 1440 CSS pixels in both themes. The routes covered project chat, a task, the factory microphone composer, Activity, both Search modes, Devices, all four Settings tabs and all four Insights tabs. Each route rendered content. The final run detected zero page exceptions and zero horizontal overflow across those 90 combinations. These are layout and navigation checks. They do not exercise every control on every page.

The Agent desk help links ran together because both buttons had zero horizontal padding and their container provided no gap. They now wrap with space between them and distinct icons. Both dialogs opened, closed with Escape and restored focus to their trigger. On mobile, the Themes cards grew wider than the viewport when session titles were long. The cards now fit the column and truncate long sample titles.

A separate local Git acceptance run used the signed-in Claude Code lead, the implementing Codex session and an independent Claude Code reviewer. A test harness supplied a checkout-specific question as text, verified Codex's answer, and handed it back. Claude resumed its original session before Béa approved commit `f28cbbb14ae1`. This run ended at review. Draft publication was verified on an earlier project run. The user's microphone, a full new voice-originated PR, physical phone pairing and assistive-technology use remain unverified in this pass.

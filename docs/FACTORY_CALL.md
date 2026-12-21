# Run a factory task by voice

Connect the repository from the **+** beside **Projects** in the sidebar (or **Connect a project** on **Activity**) and select its local checkout. For the Claude → Codex → Béa workflow, sign in to Claude Code, Codex and the GitHub CLI on the desktop and install Python 3. Béa is the name of the independent reviewer in this example. The seed checkout provides the PR base. Codex edits in a separate task worktree.

## Set up audio

1. On macOS, open [Start local voice.command](../scripts/Start%20local%20voice.command). The first launch downloads the Pocket TTS executable and English voice model. Leave the server window open.
2. Open **Settings → Voices** to choose and preview the Pocket TTS presets for the lead, worker and reviewer. You can also choose a voice for a named project participant. Voice choices are saved in this browser. On the same tab, **Speech service** controls microphone transcription. Choose local speech when the app reports it available for your Mac.
3. Allow microphone access in your browser. If the embedded browser stalls, select the microphone button in the composer and choose **Open in system browser**, then grant access in the signed-in tab.

![Voice settings showing role presets and an example project participant](../.github/assets/screenshot-voice-settings.png)

## Talk to an agent or dictate a message

![The project composer with the + menu, recipient picker, dictation and Voice buttons](../.github/assets/screenshot-compact-composer.png)

Select **Voice**, choose a listening agent and select **Start** for a two-way voice session. A slim bar above the composer shows who is speaking, with **Switch**, **Mute**, **Interrupt**, and **Continue in chat**. Captions appear as you speak. Say **“switch to”** and the name shown in Projects to talk to another agent, or **“return to lead”** to return to the first agent. Pocket TTS speaks their replies using their assigned voices.

Use the microphone button to dictate into the message draft. Edit it and send when you’re ready.

## Give Claude a task and follow the work

1. Open the project and type **/factory** followed by a short brief, or choose **Start factory run** from the composer’s **+** menu. A factory card appears in the thread. Check the checkout, PR base and the lead, worker and reviewer names. Select **Start by voice** and describe the desired change and how to verify it, or select **Start run** to run it from the typed brief.
2. Listen to the readback, including the PR destination. Say **“confirm factory run”** when it matches what you want.
3. Wait for the worker-ready message, then say **“switch to Codex.”** Use the worker’s displayed name if it differs. Pause between questions to hear the replies, then say **“back to Claude”** to return control to the lead.
4. Choose **Continue in chat** to type to Codex in the same task. Use **Resume voice** while the worker consultation is open. Choose **Interrupt** to skip the rest of an agent’s reply and take the next turn.
5. Follow the lead, worker, and reviewer activity in the task thread. Its **Run record** shows the implementation commit, the reviewer’s decision on that revision and the publication result. If approval and applicable checks pass, the lead can open the authorized draft PR and the link appears in the thread. A later commit needs a review of its own. **Continue in chat** releases the microphone.

The sample workspace shows the project room: the presence strip, a collapsed exchange between agents and a reply addressed to you.

![Sample project conversation with the presence strip and collapsed agent chatter](../.github/assets/screenshot-factory-composer.png)

The handoff review panel displays the commit in both the working copy and the reviewer’s decision. The screenshot uses a local fixture.

![Handoff review showing the working copy commit and the approval on that same revision](../.github/assets/screenshot-commit-review.png)

If the call is unavailable, check microphone permission and use **Preview voice** to check playback independently. If an interactive project agent shows as away, check its terminal for sign-in, trust or tool prompts. For a factory worker, wait for the task's worker-ready message before switching. If publication stops, check the task thread for the failure and any available recovery action.

//! Local desktop turns for an opted-in factory worker consultation.
use super::{factory_agents, run_root, summarize, FactoryRequest, FactorySummary, LAUNCH};
use crate::{Daemon, Response};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Ask,
    Return,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceTurn {
    room: String,
    id: String,
    task: String,
    action: Action,
    #[serde(default)]
    text: String,
    request_id: String,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    room: String,
    run: String,
    task: String,
    action: Action,
    text: String,
    submitted_at: i64,
}

impl VoiceTurn {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.id.len() == 24 && self.id.bytes().all(|c| c.is_ascii_hexdigit()),
            "Invalid factory run."
        );
        ensure!(
            (8..=64).contains(&self.request_id.len())
                && self
                    .request_id
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() || c == b'-'),
            "Invalid voice turn ID."
        );
        ensure!(
            self.text.len() <= 4000 && (self.action == Action::Return || !self.text.is_empty()),
            "Enter a question of up to 4,000 bytes."
        );
        Ok(())
    }

    /// An exact retry is valid after the worker closes the consultation.
    fn accept(&self, summary: &FactorySummary, entries: &[Entry], now: i64) -> Result<bool> {
        ensure!(
            summary.voice_handoff && summary.task.as_deref() == Some(&self.task),
            "Voice handoff is unavailable for this task."
        );
        if let Some(prior) = entries.iter().find(|e| e.id == self.request_id) {
            ensure!(
                prior.action == self.action
                    && prior.text == self.text
                    && prior.task == self.task
                    && prior.room == self.room
                    && prior.run == self.id,
                "Voice turn ID already used."
            );
            return Ok(false);
        }
        ensure!(
            summary.status == "running"
                && summary.voice_phase.as_deref() == Some("worker")
                && summary.voice_until.is_some_and(|end| now < end),
            "The worker consultation has closed."
        );
        ensure!(
            !entries.iter().any(|e| e.action == Action::Return),
            "The conversation is already returning to the lead."
        );
        ensure!(
            self.action == Action::Return || entries.len() < 8,
            "This consultation has reached eight questions. Return to the lead."
        );
        Ok(true)
    }
}

impl Daemon {
    pub(crate) fn factory_voice_turn(&self, mut turn: VoiceTurn) -> Result<Response> {
        turn.text = turn.text.trim().to_owned();
        turn.validate()?;
        self.factory_connection()?;
        let _guard = LAUNCH.lock().unwrap_or_else(|e| e.into_inner());
        let run = run_root()?.join(&turn.id);
        let request: FactoryRequest = serde_json::from_slice(&fs::read(run.join("request.json"))?)?;
        ensure!(request.room == turn.room, "Run belongs to another project.");
        // A long-running database write must finish before we sample the
        // consultation's current phase and expiry, not after admission.
        let store = self.write_lock();
        let summary = summarize(&run, &request);
        let state_dir = run.join("state");
        let inbox = state_dir.join("voice-inbox.jsonl");
        let mut entries = read_inbox(&inbox)?;
        let now = chrono::Utc::now().timestamp();
        let new = turn.accept(&summary, &entries, now)?;
        let record = summary.record.context("Worker session is unavailable.")?;
        let [(lead, _), (worker, _), _] = factory_agents(&request, &turn.id);
        ensure!(
            record.lead == lead && record.worker == worker,
            "The original factory agents are unavailable."
        );
        let to = match turn.action {
            Action::Ask => record.worker,
            Action::Return => record.lead,
        };
        let text = if turn.text.is_empty() {
            "Return to lead"
        } else {
            &turn.text
        };
        let receipt = format!("factory-voice:{}:{}", turn.id, turn.request_id);
        let message = store.crew_transaction(|store| {
            ensure!(
                store.task(&turn.task)?.is_some_and(|t| t.room == turn.room),
                "Task is unavailable in this project."
            );
            if !new && store.meta_get(&receipt)?.is_some() {
                return Ok(None);
            }
            let id = store.room_post(&turn.room, "human", text, Some(&to), true, now)?;
            store.link_task_post(&turn.task, id)?;
            store.meta_set(&receipt, &id.to_string())?;
            if new {
                entries.push(Entry {
                    id: turn.request_id.clone(),
                    room: turn.room.clone(),
                    run: turn.id.clone(),
                    task: turn.task.clone(),
                    action: turn.action.clone(),
                    text: turn.text.clone(),
                    submitted_at: now,
                });
                let mut out = tempfile::NamedTempFile::new_in(&state_dir)?;
                for entry in &entries {
                    serde_json::to_writer(&mut out, entry)?;
                    out.write_all(b"\n")?;
                }
                out.as_file().sync_all()?;
                ensure!(
                    summary
                        .voice_until
                        .is_some_and(|deadline| chrono::Utc::now().timestamp() < deadline),
                    "The worker consultation has closed."
                );
                out.persist(&inbox)?;
            }
            Ok(Some(id))
        })?;
        drop(store);
        if let Some(id) = message {
            self.rooms.notify();
            self.relay(id);
        }
        Ok(Response::FactoryRun { id: turn.id })
    }
}

fn read_inbox(path: &Path) -> Result<Vec<Entry>> {
    match fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
        Ok(meta) => ensure!(meta.len() <= 256 * 1024, "Invalid voice inbox."),
    }
    fs::read_to_string(path)?
        .lines()
        .map(|line| Ok(serde_json::from_str(line)?))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> (VoiceTurn, FactorySummary) {
        let turn = VoiceTurn {
            room: "github.com/example/desk".into(),
            id: "a".repeat(24),
            task: "tk_one".into(),
            action: Action::Ask,
            text: "What changed?".into(),
            request_id: "aabb0011".into(),
        };
        let summary = FactorySummary {
            voice_handoff: true,
            voice_phase: Some("worker".into()),
            voice_greeting: None,
            voice_until: Some(120),
            id: turn.id.clone(),
            task: Some(turn.task.clone()),
            status: "running".into(),
            record: None,
            brief: String::new(),
        };
        (turn, summary)
    }

    fn accepted(turn: &VoiceTurn) -> Entry {
        Entry {
            id: turn.request_id.clone(),
            room: turn.room.clone(),
            run: turn.id.clone(),
            task: turn.task.clone(),
            action: turn.action.clone(),
            text: turn.text.clone(),
            submitted_at: 100,
        }
    }

    #[test]
    fn admission_requires_current_worker_task_before_deadline() {
        let (mut turn, mut summary) = sample();
        assert!(turn.validate().is_ok());
        assert!(turn.accept(&summary, &[], 119).unwrap());
        assert!(turn.accept(&summary, &[], 120).is_err());
        summary.voice_handoff = false;
        assert!(turn.accept(&summary, &[], 100).is_err());
        summary.voice_handoff = true;
        turn.task = "other".into();
        assert!(turn.accept(&summary, &[], 100).is_err());
        turn.task = "tk_one".into();
        summary.voice_phase = Some("reviewing".into());
        assert!(turn.accept(&summary, &[], 100).is_err());
    }

    #[test]
    fn return_closes_intake_and_identical_retries_have_no_new_turn() {
        let (mut turn, summary) = sample();
        let sent = vec![accepted(&turn)];
        assert!(!turn.accept(&summary, &sent, 1000).unwrap());
        turn.text.push('?');
        assert!(turn.accept(&summary, &sent, 100).is_err());
        turn.action = Action::Return;
        turn.request_id = "aabb0022".into();
        turn.text.clear();
        assert!(turn.validate().is_ok());
        assert!(turn.accept(&summary, &sent, 100).unwrap());
        let returned = vec![accepted(&turn)];
        turn.request_id = "aabb0033".into();
        assert!(turn.accept(&summary, &returned, 100).is_err());
    }

    #[test]
    fn reject_paths_and_long_or_extra_questions() {
        let (mut turn, summary) = sample();
        let full = (0..8)
            .map(|i| {
                let mut e = accepted(&turn);
                e.id = format!("b000000{i}");
                e
            })
            .collect::<Vec<_>>();
        assert!(turn.accept(&summary, &full, 100).is_err());
        turn.action = Action::Return;
        assert!(turn.accept(&summary, &full, 100).unwrap());
        turn.text = "x".repeat(4001);
        assert!(turn.validate().is_err());
        turn.text.clear();
        turn.id = "../state".into();
        assert!(turn.validate().is_err());
    }
}

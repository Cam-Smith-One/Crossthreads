//! Expose native delegation evidence without treating every project participant as a child.
use crate::{Daemon, Response};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Agent {
    pub id: String,
    pub title: String,
    pub tool: String,
    pub parent: String,
    pub parent_id: Option<String>,
    pub parent_title: Option<String>,
}

fn codex_meta(path: &Path) -> Option<(String, Option<String>)> {
    let f = File::open(path).ok()?;
    if !f.metadata().ok()?.is_file() {
        return None;
    }
    let mut line = Vec::new();
    BufReader::new(f)
        .take(1024 * 1024)
        .read_until(b'\n', &mut line)
        .ok()?;
    let event: serde_json::Value = serde_json::from_slice(&line).ok()?;
    if event["type"] != "session_meta" {
        return None;
    }
    let p = &event["payload"];
    let id = p["id"].as_str().or_else(|| p["session_id"].as_str())?;
    let source = p.pointer("/source/subagent");
    let parent = source.and_then(|s| {
        s.pointer("/thread_spawn/parent_thread_id")
            .and_then(|v| v.as_str())
            .or_else(|| p["parent_thread_id"].as_str())
    });
    Some((
        id.into(),
        parent
            .filter(|s| !s.is_empty() && *s != id)
            .map(str::to_owned),
    ))
}

fn claude_parent(path: &Path) -> Option<String> {
    let dir = path.parent()?;
    if dir.file_name()? != "subagents" || !path.file_stem()?.to_str()?.starts_with("agent-") {
        return None;
    }
    let parent = dir.parent()?;
    Some(parent.with_extension("jsonl").to_str()?.into())
}

fn lineage(rows: Vec<(String, String, String, String)>) -> Vec<Agent> {
    let mut sessions = HashMap::new();
    let mut children = Vec::new();
    for (id, tool, path, title) in rows {
        let path = Path::new(&path);
        let (identity, parent) = if tool == "codex" {
            match codex_meta(path) {
                Some(meta) => meta,
                None => continue,
            }
        } else {
            (path.to_string_lossy().into_owned(), claude_parent(path))
        };
        sessions.insert((tool.clone(), identity), (id.clone(), title.clone()));
        if let Some(parent) = parent {
            children.push((id, title, tool, parent));
        }
    }
    children
        .into_iter()
        .map(|(id, title, tool, parent)| {
            let found = sessions.get(&(tool.clone(), parent.clone()));
            let label = if tool == "claude-code" {
                Path::new(&parent)
                    .file_stem()
                    .and_then(|p| p.to_str())
                    .unwrap_or(&parent)
            } else {
                &parent
            };
            Agent {
                id,
                title,
                tool,
                parent: label.into(),
                parent_id: found.map(|p| p.0.clone()),
                parent_title: found.map(|p| p.1.clone()),
            }
        })
        .collect()
}

impl Daemon {
    pub(crate) fn project_subagents(&self, room: &str, index: bool) -> anyhow::Result<Response> {
        if index {
            let key = crate::rooms::room_id(room);
            ct_index::index_project_agents(&key, |c| {
                let mut store = self.write_lock();
                store.upsert_conversation(c)?;
                if let Some(project) = c.project.as_deref() {
                    store.set_repo_key(project, &key)?;
                }
                Ok(())
            })?;
        }
        let rows = self
            .read_lock()
            .project_agent_transcripts(&crate::rooms::room_id(room))?;
        Ok(Response::ProjectSubagents {
            agents: lineage(rows),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_native_parents_and_skips_unrelated_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("rollout.jsonl");
        std::fs::write(&p,r#"{"type":"session_meta","payload":{"id":"sub","source":{"subagent":{"thread_spawn":{"parent_thread_id":"lead"}}}}}"#).unwrap();
        let lead = dir.path().join("lead.jsonl");
        std::fs::write(&lead,r#"{"type":"session_meta","payload":{"id":"lead","parent_thread_id":"unrelated","source":"cli"}}"#).unwrap();
        let row = |id: &str, tool: &str, path: &Path| {
            (
                id.into(),
                tool.into(),
                path.display().to_string(),
                id.into(),
            )
        };
        let children = lineage(vec![
            row("first", "codex", &lead),
            row("worker", "codex", &p),
            row("claude", "claude-code", &lead),
            row(
                "agent",
                "claude-code",
                &dir.path().join("lead/subagents/agent-b.jsonl"),
            ),
        ]);
        assert_eq!(children.len(), 2);
        assert_eq!(children[0].parent_id.as_deref(), Some("first"));
        assert_eq!(children[1].parent_id.as_deref(), Some("claude"));
    }
}

//! Commit-pinned review requests and decisions reported by room agents.
use crate::Store;
use anyhow::{ensure, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceReview {
    pub id: String,
    pub head: String,
    pub base: String,
    pub reviewer: String,
    pub assignee: String,
    pub state: String,
    pub response: Option<String>,
}

impl Store {
    pub fn workspace_reviews(&self, room: &str, task: &str) -> Result<Vec<WorkspaceReview>> {
        let mut stmt = self.conn.prepare("SELECT id,head,base,reviewer,assignee,state,response FROM workspace_reviews WHERE room=? AND task=? ORDER BY rowid DESC")?;
        let rows = stmt.query_map([room, task], |r| {
            Ok(WorkspaceReview {
                id: r.get(0)?,
                head: r.get(1)?,
                base: r.get(2)?,
                reviewer: r.get(3)?,
                assignee: r.get(4)?,
                state: r.get(5)?,
                response: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn start_workspace_review(
        &self,
        room: &str,
        task: &str,
        head: &str,
        base: &str,
        reviewer: &str,
        assignee: &str,
        request: &str,
    ) -> Result<(String, bool)> {
        if let Some((id, matches)) = self.conn.query_row("SELECT id,task=? AND head=? AND base=? AND reviewer=? FROM workspace_reviews WHERE room=? AND request_id=?",
          params![task,head,base,reviewer,room,request], |r| Ok((r.get(0)?,r.get::<_,bool>(1)?))).optional()? {
            ensure!(matches,"Request ID already used for another review."); return Ok((id,false));
        }
        let id = self.conn.query_row("INSERT INTO workspace_reviews(id,room,task,head,base,reviewer,assignee,request_id) VALUES ('rv_' || lower(hex(randomblob(12))),?,?,?,?,?,?,?) RETURNING id",
            params![room,task,head,base,reviewer,assignee,request],|r|r.get(0))?;
        Ok((id, true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_an_exact_decision_for_the_requested_revision_finishes_a_review() {
        let db = Store::open_in_memory().unwrap();
        let (id, created) = db
            .start_workspace_review("demo", "tk_a", "1234", "0001", "bea", "codex", "req-a")
            .unwrap();
        assert!(created);
        assert_eq!(
            db.start_workspace_review("demo", "tk_a", "1234", "0001", "bea", "codex", "req-a")
                .unwrap(),
            (id.clone(), false)
        );
        let line = format!("APPROVE {id} 1234 tk_a\nVerified retries.");
        for (room, author, text, human) in [
            ("demo", "ada", line.clone(), false),
            ("else", "bea", line.clone(), false),
            ("demo", "bea", line.clone(), true),
            ("demo", "bea", line.replace("1234", "1235"), false),
        ] {
            db.room_post(room, author, &text, Some("human"), human, 1)
                .unwrap();
        }
        assert_eq!(
            db.workspace_reviews("demo", "tk_a").unwrap()[0].state,
            "requested"
        );
        db.room_post("demo", "bea", &line, Some("human"), false, 2)
            .unwrap();
        db.room_post(
            "demo",
            "bea",
            &line.replace("APPROVE", "REQUEST_CHANGES"),
            Some("human"),
            false,
            3,
        )
        .unwrap();
        let approved = &db.workspace_reviews("demo", "tk_a").unwrap()[0];
        assert_eq!(approved.state, "approved");
        assert_eq!(approved.response.as_deref(), Some(line.as_str()));
    }
}

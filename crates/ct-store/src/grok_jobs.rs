//! Desktop-local delivery receipts for an explicitly assigned Grok Bot task.
use crate::Store;
use anyhow::Result;
use rusqlite::{params, OptionalExtension};

pub struct Job {
    pub task: String,
    pub room: String,
    pub remote_id: String,
    pub url: String,
    pub bot: String,
    pub status: String,
    pub message: String,
    pub source_task: String,
    pub retry_request: String,
}

impl Store {
    pub fn grok_job(&self, task: &str) -> Result<Option<Job>> {
        Ok(self.conn.query_row(
            "SELECT task,room,remote_id,url,bot,status,message,source_task,retry_request FROM grok_jobs WHERE task=?1",
            [task], |r| Ok(Job { task:r.get(0)?, room:r.get(1)?, remote_id:r.get(2)?, url:r.get(3)?, bot:r.get(4)?, status:r.get(5)?, message:r.get(6)?, source_task:r.get(7)?, retry_request:r.get(8)? })
        ).optional()?)
    }

    pub fn save_grok_job(&self, j: &Job, now: i64) -> Result<()> {
        self.conn.execute("INSERT INTO grok_jobs(task,room,remote_id,url,bot,status,message,source_task,retry_request,polled)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(task) DO UPDATE SET remote_id=excluded.remote_id,url=excluded.url,bot=excluded.bot,status=excluded.status,message=excluded.message,retry_request=excluded.retry_request,polled=excluded.polled",
            params![j.task,j.room,j.remote_id,j.url,j.bot,j.status,j.message,j.source_task,j.retry_request,now])?;
        Ok(())
    }

    pub fn grok_room_enabled(&self, room: &str, url: &str, bot: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM grok_room_routing WHERE room=?1 AND url=?2 AND bot=?3)",
            params![room, url, bot],
            |r| r.get(0),
        )?)
    }

    pub fn set_grok_room(
        &self,
        room: &str,
        url: &str,
        bot: &str,
        enabled: bool,
        now: i64,
    ) -> Result<()> {
        if enabled {
            self.conn.execute("INSERT INTO grok_room_routing(room,url,bot,enabled_at,existing_tasks)
                VALUES(?1,?2,?3,?4,(SELECT coalesce(max(rowid),0) FROM room_tasks))
                ON CONFLICT(room) DO UPDATE SET url=excluded.url,bot=excluded.bot,enabled_at=excluded.enabled_at,
                existing_tasks=excluded.existing_tasks WHERE url<>excluded.url OR bot<>excluded.bot",
                params![room,url,bot,now])?;
        } else {
            self.conn
                .execute("DELETE FROM grok_room_routing WHERE room=?1", [room])?;
        }
        Ok(())
    }

    pub fn freeze_grok_payload(
        &self,
        remote: &str,
        title: &str,
        brief: &str,
    ) -> Result<(String, String)> {
        self.conn.execute(
            "INSERT OR IGNORE INTO grok_payloads(remote_id,title,brief) VALUES(?1,?2,?3)",
            params![remote, title, brief],
        )?;
        Ok(self.conn.query_row(
            "SELECT title,brief FROM grok_payloads WHERE remote_id=?1",
            [remote],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    pub fn next_grok_job(
        &self,
        url: &str,
        bot: &str,
        author: &str,
    ) -> Result<Option<(String, String, bool)>> {
        Ok(self.conn.query_row("SELECT room,task,new FROM (
            SELECT room,task,0 AS new,polled AS since FROM grok_jobs WHERE status='pending' AND url=?1 AND bot=?2
            UNION ALL
            SELECT t.room,t.id,1,t.created FROM room_tasks t JOIN grok_room_routing r ON r.room=t.room
            WHERE r.url=?1 AND r.bot=?2 AND t.owner=?3 AND t.status='todo'
              AND t.rowid>r.existing_tasks AND t.created>=r.enabled_at
              AND NOT EXISTS(SELECT 1 FROM grok_jobs j WHERE j.task=t.id)
        ) ORDER BY since,task LIMIT 1",params![url,bot,author],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn room_consent_pins_destination_and_skips_preexisting_tasks() {
        let store = Store::open_in_memory().unwrap();
        let url = "https://relay.test";
        let bot = "assistant";
        let owner = "grok-bot/assistant";
        let add = |room: &str, who: &str, at: i64| {
            store
                .add_task(room, "Review", "Brief", who, &[], "claude", "local", at)
                .unwrap()
        };
        add("project", owner, 101); // Even a skewed clock cannot admit an existing task.
        store.set_grok_room("project", url, bot, true, 100).unwrap();
        add("other", owner, 102);
        add("project", "codex", 102);
        add("project", owner, 99); // Old task first seen by sync after consent.
        assert!(store.next_grok_job(url, bot, owner).unwrap().is_none());
        let eligible = add("project", owner, 100);
        store.set_grok_room("project", url, bot, true, 103).unwrap(); // Retry keeps the original boundary.
        assert_eq!(
            store.next_grok_job(url, bot, owner).unwrap(),
            Some(("project".into(), eligible.id.clone(), true))
        );
        assert!(store
            .next_grok_job("https://other.test", bot, owner)
            .unwrap()
            .is_none());
        assert!(store.next_grok_job(url, "other", owner).unwrap().is_none());
        store
            .set_grok_room("project", url, bot, false, 105)
            .unwrap();
        assert!(store.next_grok_job(url, bot, owner).unwrap().is_none());
        assert_eq!(
            store
                .freeze_grok_payload("attempt", "original", "body")
                .unwrap(),
            store
                .freeze_grok_payload("attempt", "edited", "new brief")
                .unwrap()
        );
    }
}

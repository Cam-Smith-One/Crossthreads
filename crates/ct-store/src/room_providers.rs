use crate::Store;
use anyhow::Result;
use rusqlite::{params, OptionalExtension};

impl Store {
    pub fn provider_config(&self, provider: &str) -> Result<Option<(String, String, bool)>> {
        Ok(self
            .conn
            .query_row(
                "SELECT model, base_url, stored_key FROM room_provider_config WHERE provider=?1",
                [provider],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    }

    pub fn save_provider_config(
        &self,
        provider: &str,
        model: &str,
        base: &str,
        key: bool,
    ) -> Result<()> {
        self.conn.execute("INSERT INTO room_provider_config(provider,model,base_url,stored_key) VALUES(?1,?2,?3,?4)
            ON CONFLICT(provider) DO UPDATE SET model=excluded.model, base_url=excluded.base_url, stored_key=excluded.stored_key",
            params![provider,model,base,key])?;
        Ok(())
    }

    pub fn provider_receipt(&self, id: &str) -> Result<Option<(String, i64, i64)>> {
        Ok(self
            .conn
            .query_row(
                "SELECT fingerprint,user_id,reply_id FROM room_provider_turns WHERE request_id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    }

    pub fn save_provider_receipt(
        &self,
        id: &str,
        fingerprint: &str,
        user: i64,
        reply: i64,
    ) -> Result<()> {
        self.conn.execute(
            "INSERT INTO room_provider_turns VALUES(?1,?2,?3,?4)",
            params![id, fingerprint, user, reply],
        )?;
        Ok(())
    }

    /// Only completed human/provider exchanges. No unrelated room participants or files.
    pub fn provider_history(&self, room: &str, author: &str) -> Result<Vec<(String, String)>> {
        let mut q = self.conn.prepare(
            "SELECT u.text,r.text FROM room_messages r
            JOIN room_provider_turns t ON t.reply_id=r.id JOIN room_messages u ON u.id=t.user_id
            WHERE r.room=?1 AND r.author=?2 ORDER BY r.id DESC LIMIT 8",
        )?;
        let rows = q.query_map(params![room, author], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

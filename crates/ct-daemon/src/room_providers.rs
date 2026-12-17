//! Local, explicitly addressed model participants. A turn sends only its own
//! conversation and (on explicit request) one assigned task's title and brief.
use crate::{rooms::room_id, Daemon, Response};
use anyhow::{bail, ensure, Context, Result};
use ct_store::{RoomTask, TaskChange};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use url::{Host, Url};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderStatus {
    pub id: String,
    pub model: String,
    pub base_url: String,
    pub author: String,
    pub has_key: bool,
    pub ready: bool,
}

struct Provider {
    id: &'static str,
    base: &'static str,
    key_env: &'static str,
}
const PROVIDERS: [Provider; 3] = [
    Provider {
        id: "openrouter",
        base: "https://openrouter.ai/api/v1",
        key_env: "OPENROUTER_API_KEY",
    },
    Provider {
        id: "vercel",
        base: "https://ai-gateway.vercel.sh/v1",
        key_env: "AI_GATEWAY_API_KEY",
    },
    Provider {
        id: "local",
        base: "http://127.0.0.1:11434/v1",
        key_env: "CROSSTHREADS_LOCAL_LLM_API_KEY",
    },
];
fn provider(id: &str) -> Result<&'static Provider> {
    PROVIDERS
        .iter()
        .find(|p| p.id == id)
        .context("Unknown room model provider.")
}
fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 192
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-:+@".contains(&b))
}
fn alias(id: &str, model: &str) -> String {
    let name = format!("provider/{id}/{}", model.to_ascii_lowercase());
    if name.len() <= 64 {
        return name;
    }
    // Keep long model IDs routable through the room relay's 64-byte sender field.
    format!(
        "{}-{}",
        &name[..48],
        &format!("{:x}", Sha256::digest(name.as_bytes()))[..15]
    )
}
fn endpoint(p: &Provider, base: &str) -> Result<String> {
    let base = base.trim().trim_end_matches('/');
    if p.id != "local" {
        ensure!(base == p.base, "This gateway has a fixed endpoint.");
        return Ok(p.base.into());
    }
    let mut url = Url::parse(base).context("Enter a loopback base URL ending in /v1.")?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path().ends_with("/v1"),
        "Enter a loopback base URL ending in /v1, without credentials, a query or a fragment."
    );
    match url.host() {
        Some(Host::Ipv4(ip)) if ip.is_loopback() => {}
        Some(Host::Ipv6(ip)) if ip.is_loopback() => {}
        Some(Host::Domain("localhost")) => {
            url.set_host(Some("127.0.0.1"))?;
        }
        _ => bail!("Local model servers must use a loopback address."),
    }
    Ok(url.to_string())
}
fn env_key(p: &Provider) -> Option<String> {
    std::env::var(p.key_env)
        .ok()
        .filter(|s| !s.trim().is_empty())
}
fn key_name(p: &Provider) -> String {
    format!("room-provider-{}", p.id)
}
fn task_for(store: &ct_store::Store, id: &str, room: &str, author: &str) -> Result<RoomTask> {
    let t = store
        .task(id)?
        .context("The assigned task no longer exists.")?;
    ensure!(
        t.room == room && t.owner == author,
        "This task is not assigned to the selected model in this room."
    );
    ensure!(
        !matches!(t.status.as_str(), "cancelled" | "done"),
        "This task is already closed."
    );
    Ok(t)
}

impl Daemon {
    fn provider_settings(&self, p: &Provider) -> Result<(ProviderStatus, bool)> {
        let (model, base_url, stored) = self
            .read_lock()
            .provider_config(p.id)?
            .unwrap_or_else(|| (String::new(), p.base.into(), false));
        let has_key = stored || env_key(p).is_some();
        let ready = !model.is_empty() && (has_key || p.id == "local");
        let author = if model.is_empty() {
            String::new()
        } else {
            alias(p.id, &model)
        };
        Ok((
            ProviderStatus {
                id: p.id.into(),
                model,
                base_url,
                has_key,
                author,
                ready,
            },
            stored,
        ))
    }
    pub(crate) fn room_providers(&self) -> Result<Response> {
        let providers = PROVIDERS
            .iter()
            .map(|p| self.provider_settings(p).map(|v| v.0))
            .collect::<Result<_>>()?;
        Ok(Response::RoomProviders { providers })
    }
    pub(crate) fn configure_provider(
        &self,
        id: &str,
        model: &str,
        base: Option<&str>,
        key: Option<&str>,
    ) -> Result<Response> {
        let _guard = self.provider_turn.try_lock().map_err(|_| {
            anyhow::anyhow!("A provider request is in progress. Try again once it finishes.")
        })?;
        let p = provider(id)?;
        let (current, mut stored) = self.provider_settings(p)?;
        let model = model.trim();
        ensure!(
            model.is_empty() || valid_model(model),
            "Enter a valid model ID."
        );
        let base = endpoint(p, base.unwrap_or(&current.base_url))?;
        ensure!(
            p.id != "local" || !stored || base == current.base_url || key.is_some(),
            "Re-enter or clear the saved key when changing the local endpoint."
        );
        if let Some(key) = key {
            ensure!(
                key.len() <= 4096 && !key.trim().bytes().any(|b| b.is_ascii_control()),
                "Invalid API key."
            );
            let key = key.trim();
            if !key.is_empty() || stored {
                ensure!(ct_llm::secrets::set(&key_name(p),Some(key)),"The system keychain could not save this change. You can also set {} in the daemon environment.",p.key_env);
            }
            stored = !key.is_empty();
        }
        self.write_lock()
            .save_provider_config(p.id, model, &base, stored)?;
        self.room_providers()
    }
    fn provider_key(&self, p: &Provider, stored: bool) -> Result<Option<String>> {
        if let Some(k) = env_key(p) {
            return Ok(Some(k));
        }
        if stored {
            return Ok(Some(ct_llm::secrets::get(&key_name(p)).context(
                "The saved API key is unavailable. Re-enter it in provider settings.",
            )?));
        }
        Ok(None)
    }
    pub(crate) fn provider_models(&self, id: &str, base: Option<&str>) -> Result<Response> {
        let p = provider(id)?;
        let (settings, stored) = self.provider_settings(p)?;
        let base = endpoint(p, base.unwrap_or(&settings.base_url))?;
        let key = if base == settings.base_url {
            self.provider_key(p, stored)?
        } else {
            None
        };
        let mut models = ct_llm::room_model_ids(&base, key.as_deref())?;
        models.retain(|s| valid_model(s));
        models.sort();
        models.dedup();
        Ok(Response::RoomProviderModels { models })
    }
    pub(crate) fn provider_turn(
        &self,
        id: &str,
        room: &str,
        text: &str,
        request_id: &str,
        expected: Option<&str>,
        task_id: Option<&str>,
    ) -> Result<Response> {
        let p = provider(id)?;
        ensure!(
            !room.trim().is_empty() && room.len() <= 512,
            "Choose a room."
        );
        let room = room_id(room);
        let text = text.trim();
        ensure!(
            !text.is_empty() && text.len() <= 16 * 1024,
            "Enter a message of up to 16 KiB."
        );
        ensure!(
            (8..=128).contains(&request_id.len())
                && request_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)),
            "A unique request ID is required."
        );
        let fingerprint = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(id, &room, text, expected, task_id))?)
        );
        // A waiting completion must leave one HTTP worker free to serve the UI.
        let _guard = self.provider_turn.try_lock().map_err(|_| {
            anyhow::anyhow!("Another model turn is running. Try again once it finishes.")
        })?;
        {
            let store = self.read_lock();
            if let Some((stored, user_id, reply_id)) = store.provider_receipt(request_id)? {
                ensure!(
                    stored == fingerprint,
                    "This request ID belongs to a different turn."
                );
                let m = store
                    .room_message(reply_id)?
                    .context("The saved reply is unavailable.")?;
                return Ok(Response::RoomProviderTurn {
                    room,
                    author: m.author,
                    user_id,
                    reply_id,
                    text: m.text,
                });
            }
        }
        let (settings, stored) = self.provider_settings(p)?;
        ensure!(
            settings.ready,
            "Configure a model ID and the provider credentials in Settings first."
        );
        let author = settings.author;
        if let Some(expected) = expected {
            ensure!(
                expected == author,
                "The configured model changed. Choose the recipient again."
            );
        }
        let key = self.provider_key(p, stored)?;
        let (task, history) = {
            let store = self.read_lock();
            (
                task_id
                    .map(|tid| task_for(&store, tid, &room, &author))
                    .transpose()?,
                store.provider_history(&room, &author)?,
            )
        };
        let mut messages = vec![
            json!({"role":"system","content":"You are a model participant in a Crossthreads room. Answer the human directly. You have no tools or filesystem access."}),
        ];
        let mut budget = 12 * 1024;
        let mut previous = Vec::new();
        for (q, a) in history {
            let size = q.len() + a.len();
            if size > budget {
                break;
            }
            budget -= size;
            previous.push((q, a));
        }
        for (q, a) in previous.into_iter().rev() {
            messages.push(json!({"role":"user","content":q}));
            messages.push(json!({"role":"assistant","content":a}));
        }
        let input = match &task {
            Some(t) => format!("{text}\n\nAssigned task: {}\n{}", t.title, t.brief),
            None => text.to_owned(),
        };
        messages.push(json!({"role":"user","content":input}));
        let answer = ct_llm::room_completion(
            &settings.base_url,
            &settings.model,
            key.as_deref(),
            messages,
        )?;
        let device = self.device_name();
        let ts = chrono::Utc::now();
        let (user_id, reply_id, note) = self.write_lock().crew_transaction(|store| {
            let mut note = None;
            if let Some(t) = &task {
                let current = task_for(store, &t.id, &room, &author)?;
                ensure!(
                    &current == t,
                    "The task changed while the model was responding. Review and retry."
                );
                store.change_task(
                    &t.id,
                    &TaskChange {
                        status: Some("done"),
                        result: Some(&answer),
                        ..Default::default()
                    },
                    &device,
                    ts.timestamp_millis(),
                )?;
                let lead = if !t.device.is_empty() && t.device != device {
                    format!("{}@{}", t.created_by, t.device)
                } else {
                    t.created_by.clone()
                };
                if !lead.is_empty() {
                    note = Some((lead, format!("{} is done: {}\n{}", t.id, t.title, answer)));
                }
            }
            let user =
                store.room_post(&room, "human", text, Some(&author), true, ts.timestamp())?;
            let reply = store.room_post(
                &room,
                &author,
                &answer,
                Some("human"),
                false,
                ts.timestamp(),
            )?;
            if let Some(task) = &task {
                store.link_task_post(&task.id, user)?;
                store.link_task_post(&task.id, reply)?;
            }
            let lead_note = note
                .map(|(lead, msg)| {
                    store.room_post(&room, &author, &msg, Some(&lead), false, ts.timestamp())
                })
                .transpose()?;
            store.room_touch(&room, &author, ts.timestamp())?;
            store.save_provider_receipt(request_id, &fingerprint, user, reply)?;
            Ok((user, reply, lead_note))
        })?;
        self.rooms_changed();
        self.relay(user_id);
        self.relay(reply_id);
        if let Some(note) = note {
            self.relay(note);
        }
        if task.is_some() {
            self.sync_soon();
        }
        Ok(Response::RoomProviderTurn {
            room,
            author,
            user_id,
            reply_id,
            text: answer,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ct_embed::HashEmbedder;
    use ct_store::Store;
    use std::thread;

    #[test]
    fn local_addresses_and_aliases() {
        let p = provider("local").unwrap();
        for url in [
            "https://outside.test/v1",
            "http://user@127.0.0.1/v1",
            "http://127.0.0.1/v1?k=x",
            "file:///v1",
        ] {
            assert!(endpoint(p, url).is_err());
        }
        assert_eq!(
            endpoint(p, "http://localhost:1234/v1/").unwrap(),
            "http://127.0.0.1:1234/v1"
        );
        assert!(endpoint(p, "http://[::1]:1234/v1").is_ok());
        assert_eq!(alias("local", "MODEL:Q4"), "provider/local/model:q4");
        assert_eq!(alias("openrouter", &"a".repeat(130)).len(), 64);
    }

    #[test]
    fn local_model_turns_share_only_addressed_context_and_deliver_assigned_task() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", server.server_addr());
        let handle = thread::spawn(move || {
            for n in 0..4 {
                let mut req = server
                    .recv_timeout(std::time::Duration::from_secs(10))
                    .unwrap()
                    .expect("expected model request");
                let body = if n == 0 {
                    assert_eq!(req.url(), "/v1/models");
                    json!({"data":[{"id":"model:Q4"},{"id":"invalid id"},{"id":"model:Q4"}]})
                } else {
                    assert_eq!(req.url(), "/v1/chat/completions");
                    let v: serde_json::Value = serde_json::from_reader(req.as_reader()).unwrap();
                    assert_eq!(v["model"], "model:Q4");
                    assert!(!v.to_string().contains("private other agent text"));
                    if n == 1 {
                        req.respond(tiny_http::Response::empty(503)).unwrap();
                        continue;
                    }
                    if n == 3 {
                        assert!(
                            v.to_string().contains("First reply")
                                && v.to_string().contains("Selected brief")
                        );
                    }
                    json!({"choices":[{"message":{"content":if n==2 {"First reply"}else{"Task result"}}}]})
                };
                req.respond(tiny_http::Response::from_string(body.to_string()))
                    .unwrap();
            }
        });
        let d = Daemon::new(
            Store::open_in_memory().unwrap(),
            Box::new(HashEmbedder::default()),
        );
        d.configure_provider("local", "model:Q4", Some(&base), None)
            .unwrap();
        let Response::RoomProviderModels { models } = d.provider_models("local", None).unwrap()
        else {
            panic!("wrong response")
        };
        assert_eq!(models, ["model:Q4"]);
        d.write_lock()
            .room_post("r", "claude", "private other agent text", None, false, 1)
            .unwrap();
        let turn = || d.provider_turn("local", "r", "Hello", "turn0001", None, None);
        assert!(turn().is_err());
        assert_eq!(d.read_lock().room_history("r", 10).unwrap().len(), 1);
        let first = turn().unwrap();
        let replay = turn().unwrap();
        assert_eq!(
            serde_json::to_value(first).unwrap(),
            serde_json::to_value(replay).unwrap()
        );
        assert!(d
            .provider_turn("local", "r", "Different", "turn0001", None, None)
            .is_err());
        let t = d
            .write_lock()
            .add_task(
                "r",
                "Design",
                "Selected brief",
                "provider/local/model:q4",
                &[],
                "claude",
                "",
                2,
            )
            .unwrap();
        assert!(d
            .provider_turn("local", "other", "answer", "turn0002", None, Some(&t.id))
            .is_err());
        d.provider_turn("local", "r", "answer", "turn0002", None, Some(&t.id))
            .unwrap();
        d.provider_turn("local", "r", "answer", "turn0002", None, Some(&t.id))
            .unwrap();
        let task = d.read_lock().task(&t.id).unwrap().unwrap();
        assert_eq!(
            (task.status.as_str(), task.result.as_str()),
            ("done", "Task result")
        );
        assert!(d
            .read_lock()
            .room_history("r", 10)
            .unwrap()
            .iter()
            .any(|m| m.to.as_deref() == Some("claude") && m.text.contains("Task result")));
        handle.join().unwrap();
    }
}

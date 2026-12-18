//! An explicitly configured relay for a named Grok Bot deployment.
use std::io::Read;
use std::sync::MutexGuard;
use std::time::Duration;

use anyhow::{anyhow, ensure, Context, Result};
use chrono::Utc;
use ct_store::{grok_jobs::Job, TaskChange};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use url::{Host, Url};

use crate::{rooms::room_id, Daemon, Response};

const CONFIG: &str = "grok-bot-relay";
const URL_ENV: &str = "CROSSTHREADS_GROK_BOT_URL";
const BOT_ENV: &str = "CROSSTHREADS_GROK_BOT_NAME";
const TOKEN_ENV: &str = "CROSSTHREADS_GROK_BOT_TOKEN";

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}
fn slug(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn endpoint(input: &str) -> Result<String> {
    let u = Url::parse(input.trim())?;
    let loopback = match u.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        Some(Host::Domain("localhost")) => true,
        _ => false,
    };
    ensure!(
        u.host().is_some()
            && (u.scheme() == "https" || u.scheme() == "http" && loopback)
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && u.path() == "/",
        "Use a relay HTTPS origin or a loopback HTTP origin, without credentials or a path."
    );
    Ok(u.origin().ascii_serialization())
}
fn digest(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}
fn author(bot: &str) -> String {
    let alias = format!("grok-bot/{}", bot.to_ascii_lowercase());
    if alias.len() <= 64 {
        alias
    } else {
        format!("{}-{}", &alias[..47], &digest(bot.as_bytes())[..16])
    }
}
fn key_name(url: &str) -> String {
    format!("{CONFIG}-{}", &digest(url.as_bytes())[..20])
}
fn token_env(url: &str) -> Option<String> {
    let configured = endpoint(&env(URL_ENV)?).ok()?;
    (configured == url).then(|| env(TOKEN_ENV)).flatten()
}
fn valid_token(s: &str) -> bool {
    (1..=4096).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())
}

struct Settings {
    url: String,
    bot: String,
    stored: bool,
}
impl Settings {
    fn ready(&self) -> bool {
        slug(&self.bot, 64)
            && endpoint(&self.url).is_ok()
            && (self.stored || token_env(&self.url).is_some())
    }
    fn token(&self) -> Result<String> {
        let token = token_env(&self.url)
            .or_else(|| {
                self.stored
                    .then(|| ct_llm::secrets::get(&key_name(&self.url)))
                    .flatten()
            })
            .context("Configure a desktop relay bearer for this relay origin.")?;
        ensure!(valid_token(&token), "The desktop relay bearer is invalid.");
        Ok(token)
    }
}
#[derive(Deserialize)]
struct Remote {
    id: String,
    bot: String,
    status: String,
    answer: Option<String>,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Delivery {
    Poll,
    Manual,
    Automatic,
}

enum Reply {
    Remote(Remote),
    Missing,
    Unavailable,
    Malformed,
    Rejected(u16),
}

fn exchange(job: &Job, title: &str, brief: &str, token: &str, submit: bool) -> Result<Reply> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout(Duration::from_secs(9))
        .build();
    let base = format!("{}/v1/tasks", job.url);
    let bearer = format!("Bearer {token}");
    let result = if submit {
        agent.post(&base).set("Authorization", &bearer).send_json(
            serde_json::json!({"id":job.remote_id,"bot":job.bot,"title":title,"brief":brief}),
        )
    } else {
        agent
            .get(&format!("{base}/{}", job.remote_id))
            .set("Authorization", &bearer)
            .call()
    };
    let response = match result {
        Ok(r) if (200..300).contains(&r.status()) => r,
        Ok(r) => return Ok(Reply::Rejected(r.status())),
        Err(ureq::Error::Status(404, _)) if !submit => return Ok(Reply::Missing),
        Err(ureq::Error::Status(code, _)) if code < 500 => return Ok(Reply::Rejected(code)),
        Err(_) => return Ok(Reply::Unavailable),
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(96 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= 96 * 1024,
        "Relay response exceeded the size limit."
    );
    let remote: Remote = serde_json::from_slice(&bytes).context("Invalid relay response.")?;
    ensure!(
        remote.id == job.remote_id && remote.bot == job.bot,
        "The relay returned another task."
    );
    ensure!(
        matches!(
            remote.status.as_str(),
            "pending" | "complete" | "failed" | "expired"
        ),
        "Unknown relay job status."
    );
    if remote.status == "complete" {
        ensure!(
            remote
                .answer
                .as_ref()
                .is_some_and(|s| !s.trim().is_empty() && s.len() <= 32 * 1024),
            "Invalid relay answer."
        );
    }
    Ok(Reply::Remote(remote))
}

impl Daemon {
    fn grok_lock(&self) -> Result<MutexGuard<'_, ()>> {
        self.bot_request
            .try_lock()
            .map_err(|_| anyhow!("Another bot request is running. Try again shortly."))
    }
    fn grok_settings(&self) -> Result<Settings> {
        let (bot, url, stored) = self
            .read_lock()
            .provider_config(CONFIG)?
            .unwrap_or_else(|| {
                (
                    env(BOT_ENV).unwrap_or_default(),
                    env(URL_ENV)
                        .and_then(|s| endpoint(&s).ok())
                        .unwrap_or_default(),
                    false,
                )
            });
        Ok(Settings { url, bot, stored })
    }
    pub(crate) fn grok_status(&self) -> Result<Response> {
        let s = self.grok_settings()?;
        Ok(Response::GrokBotStatus {
            ready: s.ready(),
            has_token: s.stored || token_env(&s.url).is_some(),
            author: if s.bot.is_empty() {
                String::new()
            } else {
                author(&s.bot)
            },
            url: s.url,
            bot: s.bot,
        })
    }
    pub(crate) fn grok_configure(
        &self,
        url: &str,
        bot: &str,
        token: Option<&str>,
    ) -> Result<Response> {
        let _guard = self.grok_lock()?;
        let url = endpoint(url)?;
        ensure!(
            slug(bot, 64),
            "Use a bot name of 1–64 letters, digits, hyphens or underscores."
        );
        let current = self.grok_settings()?;
        let mut stored = current.stored && current.url == url;
        if let Some(value) = token {
            ensure!(
                value.is_empty() || valid_token(value),
                "Invalid desktop relay bearer."
            );
            if !value.is_empty() || stored {
                ensure!(ct_llm::secrets::set(&key_name(&url),Some(value)),
                    "The system keychain could not save the token. Set CROSSTHREADS_GROK_BOT_URL and CROSSTHREADS_GROK_BOT_TOKEN on the daemon instead.");
            }
            stored = !value.is_empty();
        }
        self.write_lock()
            .save_provider_config(CONFIG, bot, &url, stored)?;
        self.grok_status()
    }

    /// Let agents discover an explicitly enabled task recipient using their normal room tools.
    pub(crate) fn grok_handoff_hint(&self, room: &str) -> Result<Option<String>> {
        let settings = self.grok_settings()?;
        if !settings.ready()
            || !self
                .read_lock()
                .grok_room_enabled(room, &settings.url, &settings.bot)?
        {
            return Ok(None);
        }
        let recipient = author(&settings.bot);
        Ok(Some(format!("This room allows task handoffs to the deployed Grok Bot {recipient}. To delegate, use crossthreads_handoff with to={recipient:?}; send only the task question and necessary context. Retrieve its answer with crossthreads_handoff_result.")))
    }

    pub(crate) fn grok_room(&self, room: &str, enabled: Option<bool>) -> Result<Response> {
        let _guard = enabled.map(|_| self.grok_lock()).transpose()?;
        ensure!(!room.trim().is_empty(), "Choose a room.");
        let room = room_id(room);
        let settings = self.grok_settings()?;
        if let Some(enabled) = enabled {
            ensure!(!enabled || settings.ready(), "Connect the bot relay first.");
            self.write_lock().set_grok_room(
                &room,
                &settings.url,
                &settings.bot,
                enabled,
                Utc::now().timestamp_millis(),
            )?;
        }
        let enabled = self
            .read_lock()
            .grok_room_enabled(&room, &settings.url, &settings.bot)?;
        Ok(Response::GrokBotRoom {
            room,
            enabled,
            author: if settings.bot.is_empty() {
                String::new()
            } else {
                author(&settings.bot)
            },
        })
    }

    /// Process one durable, authorized delivery at a time, including when the board is closed.
    pub fn spawn_grok_bot_worker(&self) -> Result<()> {
        let daemon = self.clone();
        std::thread::Builder::new()
            .name("grok-bot-relay".into())
            .spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(6));
                    // A transport outage leaves the job pending. The configured URL and
                    // pinned room membership are rechecked on every tick.
                    let _ = daemon.grok_sync();
                }
            })?;
        Ok(())
    }

    pub(crate) fn grok_sync(&self) -> Result<Response> {
        let _guard = self.grok_lock()?;
        let s = self.grok_settings()?;
        if !s.ready() {
            return Ok(Response::GrokBotSync { id: None });
        }
        let next = self
            .read_lock()
            .next_grok_job(&s.url, &s.bot, &author(&s.bot))?;
        if let Some((room, id, new)) = next {
            self.grok_job_locked(
                &room,
                &id,
                if new {
                    Delivery::Automatic
                } else {
                    Delivery::Poll
                },
                false,
                None,
                None,
            )?;
            return Ok(Response::GrokBotSync { id: Some(id) });
        }
        Ok(Response::GrokBotSync { id: None })
    }

    pub(crate) fn grok_job(
        &self,
        room: &str,
        id: &str,
        submit: bool,
        retry: bool,
        request: Option<&str>,
        source: Option<&str>,
    ) -> Result<Response> {
        let _guard = self.grok_lock()?;
        self.grok_job_locked(
            room,
            id,
            if submit {
                Delivery::Manual
            } else {
                Delivery::Poll
            },
            retry,
            request,
            source,
        )
    }

    fn grok_job_locked(
        &self,
        room: &str,
        id: &str,
        delivery: Delivery,
        retry: bool,
        request: Option<&str>,
        source: Option<&str>,
    ) -> Result<Response> {
        let submit = delivery != Delivery::Poll;
        let room = room_id(room);
        let task = self.read_lock().task(id)?.context("Task missing.")?;
        ensure!(task.room == room, "Task belongs to another room.");
        let settings = self.grok_settings()?;
        let prior = self.read_lock().grok_job(id)?;
        let report = |status: &str, message: &str| Response::GrokBotJob {
            id: id.into(),
            room: room.clone(),
            status: status.into(),
            message: message.into(),
        };
        if prior.is_none() && !submit {
            return Ok(report("unassigned", ""));
        }
        let mut fresh = prior.is_none();
        let request = if retry {
            let r = request.context("A retry needs a request ID.")?;
            ensure!(slug(r, 128), "Invalid retry request ID.");
            r
        } else {
            ""
        };
        if let Some(ref job) = prior {
            if job.status == "done"
                || (job.status == "failed" && (!retry || request == job.retry_request))
            {
                return Ok(report(&job.status, &job.message));
            }
            fresh = retry && job.status == "failed";
            ensure!(
                job.url == settings.url && job.bot == settings.bot,
                "Restore the original relay and bot configuration to continue this task."
            );
        }
        ensure!(
            settings.ready(),
            "Configure the Grok Bot relay before assigning this task."
        );
        let token = settings.token()?;
        let mut job = if fresh {
            ensure!(
                task.status != "done" && task.status != "cancelled",
                "This task is already closed."
            );
            let source = source
                .or_else(|| prior.as_ref().map(|j| j.source_task.as_str()))
                .unwrap_or("");
            if !source.is_empty() {
                ensure!(
                    self.read_lock()
                        .task(source)?
                        .is_some_and(|t| t.room == room),
                    "The source task must belong to this room."
                );
            }
            let job = Job {
                task: id.into(),
                room: room.clone(),
                remote_id: digest(&serde_json::to_vec(&(
                    id,
                    &room,
                    &settings.url,
                    &settings.bot,
                    request,
                ))?),
                url: settings.url,
                bot: settings.bot,
                status: "pending".into(),
                message: "Awaiting the bot relay.".into(),
                source_task: source.into(),
                retry_request: request.into(),
            };
            let writer = author(&job.bot);
            let now = Utc::now();
            let device = self.device_name();
            let posted = self.write_lock().crew_transaction(|store| {
                if delivery == Delivery::Automatic {
                    let current = store.task(id)?.context("Task missing.")?;
                    ensure!(
                        current.status == "todo" && current.owner == writer && current.room == room,
                        "The task assignment changed."
                    );
                }
                store.freeze_grok_payload(&job.remote_id, &task.title, &task.brief)?;
                store.save_grok_job(&job, now.timestamp_millis())?;
                store.change_task(
                    id,
                    &TaskChange {
                        owner: Some(&writer),
                        status: Some("doing"),
                        ..Default::default()
                    },
                    &device,
                    now.timestamp_millis(),
                )?;
                if delivery == Delivery::Automatic {
                    // The lead's handoff already posted the addressed assignment.
                    return Ok(None);
                }
                Ok(Some(store.room_post(
                    &room,
                    "human",
                    &format!("[{id}] {}\n{}", task.title, task.brief),
                    Some(&writer),
                    true,
                    now.timestamp(),
                )?))
            })?;
            self.rooms_changed();
            if let Some(posted) = posted {
                self.relay(posted);
            }
            self.sync_soon();
            job
        } else {
            prior.context("No pending delivery.")?
        };
        if job.status == "unconfirmed" && !submit {
            return Ok(report(&job.status, &job.message));
        }
        let (title, brief) =
            self.write_lock()
                .freeze_grok_payload(&job.remote_id, &task.title, &task.brief)?;
        let response = exchange(&job, &title, &brief, &token, submit).unwrap_or(Reply::Malformed);
        job.status = "pending".into();
        let mut answer = None;
        match response {
            Reply::Unavailable => {
                job.message = "Relay unavailable. Checking the same delivery again is safe.".into();
            }
            Reply::Malformed => {
                job.status = "unconfirmed".into();
                job.message = "The relay returned an invalid receipt. Verify its configuration, then retry the same delivery.".into();
            }
            Reply::Rejected(code) => {
                job.status = "unconfirmed".into();
                job.message = format!("Relay returned HTTP {code}. Check its configuration, then retry the same delivery.");
            }
            Reply::Missing => {
                job.status = "unconfirmed".into();
                job.message = "The relay has no receipt. Retry to resend the same delivery.".into();
            }
            Reply::Remote(remote) => match remote.status.as_str() {
                "pending" => job.message = "Awaiting the bot’s answer.".into(),
                "complete" => {
                    job.status = "done".into();
                    job.message = "Bot answered in the room.".into();
                    answer = remote.answer;
                }
                "failed" | "expired" => {
                    job.status = "failed".into();
                    job.message = format!(
                        "Relay delivery {}. An explicit retry starts a new attempt.",
                        remote.status
                    );
                }
                _ => return Err(anyhow!("Unknown relay job status.")),
            },
        }
        let now = Utc::now();
        let device = self.device_name();
        let writer = author(&job.bot);
        let posted = self.write_lock().crew_transaction(|store| {
            store.save_grok_job(&job, now.timestamp_millis())?;
            if matches!(job.status.as_str(), "pending" | "unconfirmed") {
                return Ok(Vec::new());
            }
            let current = store.task(id)?.context("Task missing.")?;
            let text = answer.as_deref().unwrap_or(&job.message);
            if current.owner == writer && (current.open() || current.status == "blocked") {
                let status = if job.status == "done" {
                    "done"
                } else {
                    "blocked"
                };
                store.change_task(
                    id,
                    &TaskChange {
                        status: Some(status),
                        result: Some(text),
                        ..Default::default()
                    },
                    &device,
                    now.timestamp_millis(),
                )?;
            }
            let source = if job.source_task.is_empty() {
                String::new()
            } else {
                format!(" [source {}]", job.source_task)
            };
            let prefix = format!("[{id}]{source} ");
            let mut remaining = text;
            let mut posted = Vec::new();
            while !remaining.is_empty() {
                let mut end = remaining.len().min(crate::rooms::MAX_TEXT - prefix.len());
                while !remaining.is_char_boundary(end) {
                    end -= 1;
                }
                posted.push(store.room_post(
                    &room,
                    &writer,
                    &format!("{prefix}{}", &remaining[..end]),
                    Some("human"),
                    false,
                    now.timestamp(),
                )?);
                remaining = &remaining[end..];
            }
            if !current.created_by.is_empty()
                && !matches!(current.created_by.as_str(), "human" | "you")
                && current.created_by != writer
            {
                let notice = format!(
                    "Task {id}: {}. Read its task result for the answer.",
                    job.message
                );
                posted.push(store.room_post(
                    &room,
                    &writer,
                    &notice,
                    Some(&current.created_by),
                    false,
                    now.timestamp(),
                )?);
            }
            store.room_touch(&room, &writer, now.timestamp())?;
            Ok(posted)
        })?;
        if !posted.is_empty() {
            self.rooms_changed();
            for id in posted {
                self.relay(id);
            }
            self.sync_soon();
        }
        Ok(report(&job.status, &job.message))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::Request;
    use ct_embed::HashEmbedder;
    use ct_store::Store;
    use serde_json::{json, Value};

    #[test]
    fn endpoint_and_bot_constraints() {
        assert_eq!(
            endpoint("https://relay.test/").unwrap(),
            "https://relay.test"
        );
        assert!(endpoint("http://[::1]:8080").is_ok());
        for invalid in [
            "http://outside.test",
            "https://user@relay.test",
            "https://relay.test/?q=1",
            "file:///tmp/test",
            "https://relay.test/path",
        ] {
            assert!(endpoint(invalid).is_err(), "{invalid}");
        }
        assert_eq!(author(&"s".repeat(64)).len(), 64);
    }

    #[test]
    fn loopback_delivery_survives_restart_and_retries_without_double_posting() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.server_addr());
        let token = "fixture-test-token";
        // Scope credentials exclusively to this test's temporary relay.
        let previous = [URL_ENV, TOKEN_ENV].map(|name| (name, std::env::var_os(name)));
        std::env::set_var(URL_ENV, &url);
        std::env::set_var(TOKEN_ENV, token);
        let handle = std::thread::spawn(move || {
            let mut initial = String::new();
            let mut second = String::new();
            for index in 0..5 {
                let mut req = server
                    .recv_timeout(Duration::from_secs(12))
                    .unwrap()
                    .unwrap();
                assert_eq!(
                    req.headers()
                        .iter()
                        .find(|h| h.field.equiv("Authorization"))
                        .unwrap()
                        .value
                        .as_str(),
                    "Bearer fixture-test-token"
                );
                let status = match index {
                    0 | 1 | 3 => {
                        assert_eq!((req.method().as_str(), req.url()), ("POST", "/v1/tasks"));
                        let payload: Value = serde_json::from_reader(req.as_reader()).unwrap();
                        assert_eq!(payload.as_object().unwrap().len(), 4);
                        assert_eq!(payload["brief"], "Only this brief.");
                        let id = payload["id"].as_str().unwrap();
                        if index == 0 {
                            initial = id.into();
                        } else if index == 1 {
                            assert_eq!(id, initial);
                        } else {
                            assert_ne!(id, initial);
                            second = id.into();
                        }
                        "pending"
                    }
                    2 => {
                        assert_eq!(req.url(), format!("/v1/tasks/{initial}"));
                        "failed"
                    }
                    _ => {
                        assert_eq!(req.url(), format!("/v1/tasks/{second}"));
                        "complete"
                    }
                };
                let id = if index < 3 { &initial } else { &second };
                req.respond(tiny_http::Response::from_string(
                    json!({"id":id,"bot":"teammate","status":status,"answer":"Actual test answer"})
                        .to_string(),
                ))
                .unwrap();
            }
        });
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("test.sqlite");
        let daemon = || Daemon::new(Store::open(&db).unwrap(), Box::new(HashEmbedder::default()));
        let d = daemon();
        let Response::GrokBotStatus { ready, .. } =
            d.grok_configure(&url, "teammate", None).unwrap()
        else {
            panic!("expected setup");
        };
        assert!(ready);
        let Response::WorkspaceTask { task } = d.handle(Request::WorkspaceTask {
            room: "test".into(),
            title: "Test relay".into(),
            brief: "Only this brief.".into(),
            request_id: None,
        }) else {
            panic!("task");
        };
        let check = |response: Response, expected: &str| match response {
            Response::GrokBotJob { status, .. } => assert_eq!(status, expected),
            other => panic!("{other:?}"),
        };
        check(
            d.grok_job("test", &task.id, false, false, None, None)
                .unwrap(),
            "unassigned",
        );
        check(
            d.grok_job("test", &task.id, true, false, None, None)
                .unwrap(),
            "pending",
        );
        check(
            d.grok_job("test", &task.id, true, false, None, None)
                .unwrap(),
            "pending",
        );
        drop(d);
        let d = daemon();
        d.grok_sync().unwrap();
        check(
            d.grok_job("test", &task.id, false, false, None, None)
                .unwrap(),
            "failed",
        );
        check(
            d.grok_job("test", &task.id, true, true, Some("retry-1"), None)
                .unwrap(),
            "pending",
        );
        d.grok_sync().unwrap();
        check(
            d.grok_job("test", &task.id, true, true, Some("retry-1"), None)
                .unwrap(),
            "done",
        );
        let store = d.read_lock();
        let done = store.task(&task.id).unwrap().unwrap();
        assert_eq!(
            (
                done.status.as_str(),
                done.owner.as_str(),
                done.result.as_str()
            ),
            ("done", "grok-bot/teammate", "Actual test answer")
        );
        let messages = store.room_messages_after("test", 0, 30).unwrap();
        assert_eq!(
            messages
                .iter()
                .filter(
                    |m| m.text.contains("Actual test answer") && m.to.as_deref() == Some("human")
                )
                .count(),
            1
        );
        handle.join().unwrap();
        for (name, value) in previous {
            if let Some(value) = value {
                std::env::set_var(name, value);
            } else {
                std::env::remove_var(name);
            }
        }
    }
}

//! Start a user-authorized factory run from the local project composer.
mod voice;
pub use voice::VoiceTurn;

use anyhow::{bail, ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::{local_auth, protocol::FactoryRequest, rooms::room_id, Daemon, Response};

fn git(project: &Path, args: &[&str]) -> Result<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(project)
        .args(args)
        .stdin(Stdio::null())
        .output()?;
    ensure!(
        output.status.success(),
        "Git could not resolve the project or its published base branch."
    );
    Ok(String::from_utf8(output.stdout)?.trim().to_owned())
}

fn validate(request: &FactoryRequest) -> Result<()> {
    ensure!(
        !request.brief.trim().is_empty() && request.brief.len() <= 8000,
        "Enter a brief of up to 8,000 bytes."
    );
    ensure!(
        (8..=64).contains(&request.request_id.len())
            && request
                .request_id
                .bytes()
                .all(|c| c.is_ascii_hexdigit() || c == b'-'),
        "Invalid request ID."
    );
    let mut roles = std::collections::HashSet::new();
    for alias in [&request.lead, &request.worker, &request.reviewer] {
        ensure!(
            (1..=24).contains(&alias.chars().count())
                && alias.starts_with(char::is_alphanumeric)
                && alias
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
                && roles.insert(alias.to_lowercase()),
            "Choose three distinct agent names (letters, digits, hyphens or underscores)."
        );
    }
    Ok(())
}

fn base_branch(project: &Path) -> Result<String> {
    let head = git(project, &["rev-parse", "HEAD"])?;
    let branch = git(project, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let upstream = git(project, &["rev-parse", "--abbrev-ref", "@{upstream}"]).ok();
    let default = git(
        project,
        &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    )
    .ok();
    let named = format!("origin/{branch}");
    let matches = git(
        project,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "--points-at",
            &head,
            "refs/remotes/origin/",
        ],
    )?;
    for candidate in [
        upstream.as_deref(),
        Some(named.as_str()),
        default.as_deref(),
        (matches.lines().count() == 1).then_some(matches.as_str()),
    ]
    .into_iter()
    .flatten()
    {
        if let Some(base) = candidate.strip_prefix("origin/") {
            if base != "HEAD" && matches.lines().any(|r| r == candidate) {
                return Ok(base.to_string());
            }
        }
    }
    bail!(
        "Choose a checkout at the tip of a published origin branch so the draft has a clear base."
    )
}

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
pub struct FactoryCheckout {
    path: PathBuf,
    branch: String,
    base: String,
    head: String,
}

fn install_runner(dir: &Path) -> Result<()> {
    for (name, contents) in [
        (
            "factory-run.py",
            include_str!("../../../scripts/factory-run.py"),
        ),
        (
            "factory-tools.py",
            include_str!("../../../scripts/factory-tools.py"),
        ),
        (
            "publish-reviewed-draft.py",
            include_str!("../../../scripts/publish-reviewed-draft.py"),
        ),
    ] {
        local_auth::write_private(&dir.join(name), contents.as_bytes())?;
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FactorySummary {
    #[serde(default)]
    voice_handoff: bool,
    voice_phase: Option<String>,
    voice_greeting: Option<String>,
    voice_until: Option<i64>,
    id: String,
    task: Option<String>,
    status: String,
    brief: String,
    #[serde(default)]
    pub record: Option<FactoryRecord>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FactoryRecord {
    lead: String,
    worker: String,
    reviewer: String,
    result: Option<String>,
    head: Option<String>,
    verdict: Option<String>,
    review_text: Option<String>,
    acknowledged: bool,
    url: Option<String>,
    checks: Vec<String>,
}

fn run_root() -> Result<PathBuf> {
    let key = fs::canonicalize(local_auth::key_path())?;
    Ok(key
        .parent()
        .context("Missing desktop profile.")?
        .join("factory-runs"))
}

fn runner_alive(pid: u32, dir: &Path) -> bool {
    #[cfg(unix)]
    {
        Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
            .is_ok_and(|out| {
                out.status.success()
                    && String::from_utf8_lossy(&out.stdout).contains(dir.to_string_lossy().as_ref())
            })
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
        Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output()
            .is_ok_and(|out| String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\"")))
    }
}

fn factory_agents(request: &FactoryRequest, id: &str) -> [(String, &'static str); 3] {
    [
        (&request.lead, "claude-code"),
        (&request.worker, "codex"),
        (&request.reviewer, "claude-code"),
    ]
    .map(|(name, tool)| (format!("{}-{}", name.trim().to_lowercase(), &id[..8]), tool))
}

fn summarize(dir: &Path, request: &FactoryRequest) -> FactorySummary {
    let state = fs::read(dir.join("state/state.json"))
        .ok()
        .and_then(|data| serde_json::from_slice::<serde_json::Value>(&data).ok())
        .unwrap_or_default();
    let status = if state["finished"].as_bool() == Some(true) {
        "finished"
    } else if dir.join("stopped").is_file() {
        "stopped"
    } else if let Some(pid) = fs::read_to_string(dir.join("pid"))
        .ok()
        .and_then(|t| t.parse::<u32>().ok())
    {
        if runner_alive(pid, dir) {
            "running"
        } else {
            "stopped"
        }
    } else if request.voice_handoff && state["head"].is_string() {
        // A worker can only take a new turn while its owning runner is live.
        "stopped"
    } else {
        // Older runners recorded a terminal milestone only in their private log.
        let blocked = fs::read_to_string(dir.join("runner.log"))
            .ok()
            .and_then(|text| {
                text.lines()
                    .last()
                    .and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok())
            })
            .is_some_and(|v| v["phase"] == "blocked");
        if blocked {
            "stopped"
        } else {
            "running"
        }
    };
    let voice_phase = state["voice_phase"].as_str().map(|phase| {
        if matches!(phase, "worker" | "waiting_worker")
            && (status != "running" || dir.join("voice-interrupted").is_file())
        {
            "expired".to_owned()
        } else {
            phase.to_owned()
        }
    });
    FactorySummary {
        voice_handoff: request.voice_handoff,
        voice_phase,
        voice_greeting: if request.voice_handoff && state["voice_lead_greeted"] == true {
            state["voice_greeting"].as_str().map(str::to_owned)
        } else {
            None
        },
        voice_until: state["voice_until"]
            .as_i64()
            .or_else(|| state["voice_until"].as_f64().map(|n| n as i64)),
        id: dir
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        record: state["lead"].as_str().map(|lead| {
            let string = |key: &str| state[key].as_str().map(str::to_owned);
            FactoryRecord {
                lead: lead.to_owned(),
                worker: string("worker").unwrap_or_default(),
                reviewer: string("reviewer").unwrap_or_default(),
                head: string("head"),
                verdict: string("verdict"),
                review_text: string("review_text"),
                result: string("result"),
                url: string("url"),
                acknowledged: state["acknowledged"].as_bool() == Some(true),
                checks: state["checks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect(),
            }
        }),
        brief: request.brief.chars().take(180).collect(),
        task: state["task"].as_str().map(String::from),
        status: status.into(),
    }
}

static LAUNCH: std::sync::Mutex<()> = std::sync::Mutex::new(());

impl Daemon {
    pub(crate) fn factory_project(&self, room: &str, supplied: &str) -> Result<PathBuf> {
        let device = self.device_name();
        let project = if !supplied.is_empty() {
            PathBuf::from(supplied)
        } else {
            self.room_folder(room)
                .or_else(|| {
                    self.read_lock()
                        .room_tasks(room)
                        .ok()?
                        .iter()
                        .find_map(|t| crate::rooms::crew::evidence::registered_project(t, &device))
                })
                .context("Choose this project's local Git checkout in the composer.")?
        };
        ensure!(project.is_absolute(), "Choose an absolute project path.");
        let project = crate::git_projects::checkout_root(&project)?;
        ensure!(
            room_id(project.to_str().context("Invalid project path.")?) == room,
            "This checkout belongs to another project."
        );
        Ok(project)
    }

    pub(crate) fn factory_checkouts(&self, room: &str, supplied: &str) -> Result<Response> {
        let room = room_id(room);
        let root = self.factory_project(&room, supplied)?;
        let list = git(&root, &["worktree", "list", "--porcelain", "-z"])?;
        let mut checkouts = Vec::new();
        for path in list
            .split('\0')
            .filter_map(|v| v.strip_prefix("worktree "))
            .map(PathBuf::from)
        {
            if let Ok(base) = base_branch(&path) {
                checkouts.push(FactoryCheckout {
                    branch: git(&path, &["symbolic-ref", "--short", "HEAD"])?,
                    head: git(&path, &["rev-parse", "HEAD"])?,
                    base,
                    path,
                });
            }
        }
        checkouts.sort_by_key(|c| c.path != root);
        Ok(Response::FactoryCheckouts { checkouts })
    }

    pub(crate) fn start_factory(&self, request: FactoryRequest) -> Result<Response> {
        self.dispatch_factory(request, false)
    }

    pub(crate) fn factory_runs(
        &self,
        room: &str,
        task: Option<&str>,
        id: Option<&str>,
    ) -> Result<Response> {
        let mut runs = Vec::new();
        let root = run_root()?;
        if root.exists() {
            for entry in fs::read_dir(root)?.flatten() {
                if id.is_some_and(|id| entry.file_name() != std::ffi::OsStr::new(id)) {
                    continue;
                }
                let path = entry.path();
                if !entry.file_name().to_string_lossy().starts_with('.') {
                    if let Some(request) = fs::read(path.join("request.json"))
                        .ok()
                        .and_then(|b| serde_json::from_slice::<FactoryRequest>(&b).ok())
                    {
                        if request.room == room {
                            // Import the exact role addresses of pre-existing runs as well.
                            let run_id = entry.file_name();
                            let id = run_id.to_string_lossy();
                            if id.len() == 24 && id.bytes().all(|c| c.is_ascii_hexdigit()) {
                                self.remember_agent_tools(room, &factory_agents(&request, &id))?;
                            }
                            let summary = summarize(&path, &request);
                            if task.is_none() || summary.task.as_deref() == task {
                                runs.push((entry.metadata()?.modified()?, summary));
                            }
                        }
                    }
                }
            }
        }
        runs.sort_by_key(|entry| std::cmp::Reverse(entry.0));
        Ok(Response::FactoryRuns {
            runs: runs.into_iter().take(10).map(|x| x.1).collect(),
        })
    }

    pub(crate) fn resume_factory(&self, room: &str, id: &str) -> Result<Response> {
        ensure!(
            id.len() == 24 && id.bytes().all(|c| c.is_ascii_hexdigit()),
            "Invalid factory run."
        );
        let request: FactoryRequest =
            serde_json::from_slice(&fs::read(run_root()?.join(id).join("request.json"))?)?;
        ensure!(request.room == room, "Run belongs to another project.");
        self.dispatch_factory(request, true)
    }

    fn factory_connection(&self) -> Result<(PathBuf, std::net::SocketAddr)> {
        let key = fs::canonicalize(local_auth::key_path())
            .context("This run needs a local desktop sign-in.")?;
        let addr = self
            .local_socket
            .get()
            .context("Desktop daemon is starting.")?;
        ensure!(
            addr.ip().is_loopback()
                && self
                    .local_key
                    .as_deref()
                    .is_some_and(|expected| fs::read_to_string(&key)
                        .is_ok_and(|v| local_auth::same(v.trim(), expected))),
            "Start the factory from your local authenticated desktop."
        );
        Ok((key, *addr))
    }

    fn dispatch_factory(&self, request: FactoryRequest, resume: bool) -> Result<Response> {
        let _launch = LAUNCH.lock().unwrap_or_else(|e| e.into_inner());
        validate(&request)?;
        let (key, addr) = self.factory_connection()?;
        let room = room_id(&request.room);
        let id = format!("{:x}", Sha256::digest(request.request_id.as_bytes()))[..24].to_owned();
        let runs = key
            .parent()
            .context("No desktop profile")?
            .join("factory-runs");
        fs::create_dir_all(&runs)?;
        local_auth::restrict_dir(&runs);
        let run = runs.join(&id);
        let payload = serde_json::to_vec(&request)?;
        let receipt = run.join("request.json");
        if run.is_dir() {
            ensure!(
                fs::read(&receipt).ok().as_ref() == Some(&payload),
                "Run ID already in use. Check the project conversation."
            );
            if !resume || summarize(&run, &request).status != "stopped" {
                return Ok(Response::FactoryRun { id });
            }
        }
        let project = self.factory_project(&room, &request.project)?;
        let repo = room
            .strip_prefix("github.com/")
            .context("Draft PR runs need a GitHub origin.")?;
        let base = base_branch(&project)?;
        let head = git(&project, &["rev-parse", "HEAD"])?;
        ensure!(
            request.expected_head.as_ref().map_or(true, |v| v == &head)
                && request.expected_base.as_ref().map_or(true, |v| v == &base),
            "The selected branch moved. Refresh the base branch and confirm the brief again."
        );
        let mcp = std::env::current_exe()?.with_file_name(if cfg!(windows) {
            "ct-mcp.exe"
        } else {
            "ct-mcp"
        });
        ensure!(mcp.is_file(), "Install ct-mcp alongside the daemon.");
        if resume {
            // A resumed run with a committed result returns directly to its
            // original lead. Its previous Codex exec cannot take more turns.
            if request.voice_handoff
                && summarize(&run, &request)
                    .record
                    .is_some_and(|r| r.head.is_some())
            {
                local_auth::write_private(&run.join("voice-interrupted"), b"")?;
            }
            install_runner(&run)?;
        } else {
            let staging = tempfile::Builder::new()
                .prefix(".starting-")
                .tempdir_in(&runs)?;
            let dir = staging.path();
            local_auth::restrict_dir(dir);
            install_runner(dir)?;
            local_auth::write_private(&dir.join("request.json"), &payload)?;
            local_auth::write_private(&dir.join("brief.txt"), request.brief.trim().as_bytes())?;
            if let Err(error) = fs::rename(dir, &run) {
                if fs::read(&receipt).ok().as_ref() == Some(&payload) {
                    return Ok(Response::FactoryRun { id });
                }
                return Err(error.into());
            }
        }
        let launch = (|| -> Result<_> {
            let mut paths = Vec::new();
            for tool in [crate::launch::Tool::ClaudeCode, crate::launch::Tool::Codex] {
                let cli = crate::launch::tool_available(tool).context(
                    "Install and sign in to Claude Code and Codex before starting the factory.",
                )?;
                if let Some(dir) = cli.parent() {
                    paths.push(dir.to_owned());
                }
            }
            paths.extend(std::env::split_paths(
                &std::env::var_os("PATH").unwrap_or_default(),
            ));
            self.remember_agent_tools(&room, &factory_agents(&request, &id))?;
            let log = fs::File::create(run.join("runner.log"))?;
            let status = Command::new(if cfg!(windows) { "python" } else { "python3" })
                .arg("-I")
                .arg(run.join("factory-run.py"))
                .arg("--project")
                .arg(&project)
                .arg("--request")
                .arg(run.join("brief.txt"))
                .arg("--run-id")
                .arg(&id)
                .arg("--state-dir")
                .arg(run.join("state"))
                .arg("--lead")
                .arg(&request.lead)
                .arg("--worker")
                .arg(&request.worker)
                .arg("--reviewer")
                .arg(&request.reviewer)
                .arg("--repo")
                .arg(repo)
                .arg("--base")
                .arg(&base)
                .arg("--expected-head")
                .arg(head)
                .arg("--publish-draft")
                .args(request.voice_handoff.then_some("--voice-handoff"))
                .current_dir(&run)
                .env("CROSSTHREADS_ADDR", addr.to_string())
                .env("CROSSTHREADS_LOCAL_KEY_FILE", &key)
                .env_remove("CROSSTHREADS_LOCAL_KEY")
                .env("PATH", std::env::join_paths(paths)?)
                .env("CROSSTHREADS_MCP_BIN", mcp)
                .stdin(Stdio::null())
                .stdout(log.try_clone()?)
                .stderr(log)
                .spawn()
                .context("Install Python 3 to start a factory run.")?;
            Ok(status)
        })();
        let mut child = match launch {
            Ok(child) => child,
            Err(error) => {
                // No child ran, so retrying the same brief is safe.
                if !resume {
                    fs::remove_dir_all(&run)?;
                }
                return Err(error);
            }
        };
        // The child independently locks its state directory; the PID lets a
        // restarted desktop distinguish a live detached child from a stopped one.
        let _ = fs::write(run.join("pid"), child.id().to_string());
        if resume {
            let _ = fs::remove_file(run.join("stopped"));
            let _ = self.room_send(
                "factory",
                &format!("Resuming run {} from its saved task and review.", &id[..8]),
                &room,
                Some("human"),
                false,
                0,
            );
        } else {
            let _ = self.room_post_human(
                &room,
                &request.brief,
                Some(&format!("{}-{}", request.lead.to_lowercase(), &id[..8])),
                None,
            );
        }
        let daemon = self.clone();
        let run_id = id.clone();
        std::thread::spawn(move || {
            let pid = child.id().to_string();
            if !child.wait().is_ok_and(|s| s.success()) {
                let _launch = LAUNCH.lock().unwrap_or_else(|e| e.into_inner());
                if fs::read_to_string(run.join("pid")).ok().as_ref() != Some(&pid) {
                    return;
                }
                let _ = fs::write(run.join("stopped"), b"");
                let _ = daemon.room_send(
                    "factory",
                    &format!(
                        "Run {} stopped. Open the project conversation for the last completed step.",
                        &run_id[..8]
                    ),
                    &room,
                    Some("human"),
                    false,
                    0,
                );
            }
        });
        Ok(Response::FactoryRun { id })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_a_stopped_run_keeps_its_original_task() {
        let dir = tempfile::tempdir().unwrap();
        let request: FactoryRequest = serde_json::from_value(serde_json::json!({
            "room":"github.com/example/repo","project":"/checkout","brief":"Update the README",
            "lead":"Claude","worker":"Codex","reviewer":"Béa","request_id":"12345678"
        }))
        .unwrap();
        fs::write(dir.path().join("runner.log"), "{\"phase\":\"blocked\"}\n").unwrap();
        fs::create_dir(dir.path().join("state")).unwrap();
        let state = dir.path().join("state/state.json");
        fs::write(&state, "{\"task\":\"tk_abc\",\"verdict\":\"approved\"}").unwrap();
        let run = summarize(dir.path(), &request);
        assert_eq!(run.task.as_deref(), Some("tk_abc"));
        assert_eq!(run.status, "stopped");
        fs::write(&state, "{\"task\":\"tk_abc\",\"finished\":true}").unwrap();
        assert_eq!(summarize(dir.path(), &request).status, "finished");

        let mut voice_request = request;
        voice_request.voice_handoff = true;
        fs::write(
            &state,
            r#"{"head":"abc","voice_phase":"worker","voice_greeting":"Ready"}"#,
        )
        .unwrap();
        let interrupted = summarize(dir.path(), &voice_request);
        assert_eq!(interrupted.status, "stopped");
        assert_eq!(interrupted.voice_phase.as_deref(), Some("expired"));
        assert!(interrupted.voice_greeting.is_none());
        fs::write(
            &state,
            r#"{"voice_phase":"worker","voice_greeting":"Ready","voice_lead_greeted":true}"#,
        )
        .unwrap();
        fs::write(dir.path().join("voice-interrupted"), b"").unwrap();
        fs::write(dir.path().join("runner.log"), "").unwrap();
        let resumed = summarize(dir.path(), &voice_request);
        assert_eq!(resumed.status, "running");
        assert_eq!(resumed.voice_phase.as_deref(), Some("expired"));
        assert_eq!(resumed.voice_greeting.as_deref(), Some("Ready"));
    }
}

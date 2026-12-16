//! Launch an interactive pair through the authenticated local desktop surface.
//! Agent aliases and task IDs distinguish concurrent runs in the same project.
use super::{
    is_executable, launch_with_args, path_str, tool_available, validate_cwd, LaunchPlan, Tool,
};
use crate::{rooms::room_id, Daemon, Response};
use anyhow::{bail, ensure, Context, Result};
use std::path::{Path, PathBuf};

fn participant(id: &str) -> Result<Tool> {
    match id {
        "claude-code" => Ok(Tool::ClaudeCode),
        "codex" => Ok(Tool::Codex),
        "gemini-cli" => Ok(Tool::Gemini),
        _ => bail!("Choose Claude Code, Codex or Gemini CLI for this pair."),
    }
}

fn mcp_binary() -> Result<PathBuf> {
    let sibling = std::env::current_exe()?.with_file_name(if cfg!(windows) {
        "ct-mcp.exe"
    } else {
        "ct-mcp"
    });
    ensure!(is_executable(&sibling), "The ct-mcp executable is missing beside the daemon. Install the complete Crossthreads release or build the workspace.");
    Ok(sibling)
}

fn session_args(tool: Tool, mcp: &Path, addr: &str, key_file: &Path) -> Result<Vec<String>> {
    let command = path_str(mcp)?;
    let key_file = path_str(key_file)?;
    let env = serde_json::json!({"CROSSTHREADS_ADDR":addr,"CROSSTHREADS_LOCAL_KEY_FILE":key_file,"CROSSTHREADS_LOCAL_KEY":""});
    Ok(match tool {
        Tool::ClaudeCode => vec![
            "--mcp-config".into(),
            serde_json::json!({"mcpServers":{"crossthreads":{"command":command, "env":env}}}).to_string(),
        ],
        Tool::Codex => vec![
            "-c".into(),
            format!(
                "mcp_servers.crossthreads={{ command = {}, env = {{ CROSSTHREADS_ADDR = {}, CROSSTHREADS_LOCAL_KEY_FILE = {}, CROSSTHREADS_LOCAL_KEY = \"\" }} }}",
                serde_json::to_string(command)?,serde_json::to_string(addr)?,serde_json::to_string(key_file)?
            ),
        ],
        Tool::Gemini => vec![],
        Tool::Grok => bail!("Unsupported crew session tool"),
    })
}

/// Add one portable stdio server to Gemini's project JSONC file. Insert into
/// the parsed object's byte range so comments and all other settings survive.
fn gemini_registration(text: &str) -> Result<Option<String>> {
    use jsonc_parser::parse_to_ast;
    use serde_json::json;
    let entry = json!({"command":"ct-mcp","env":{
        "CROSSTHREADS_ADDR":"$CROSSTHREADS_CREW_ADDR",
        "CROSSTHREADS_LOCAL_KEY_FILE":"$CROSSTHREADS_CREW_KEY_PATH",
        "CROSSTHREADS_LOCAL_KEY":""
    }});
    let parsed = parse_to_ast(text, &Default::default(), &Default::default())?;
    let root = parsed
        .value
        .as_ref()
        .and_then(|v| v.as_object())
        .context("Gemini settings must contain a JSON object.")?;
    let (target, addition) = if let Some(prop) = root.get("mcpServers") {
        let servers = prop
            .value
            .as_object()
            .context("Gemini mcpServers must contain an object.")?;
        if let Some(existing) = servers.get("crossthreads_crew") {
            let prior: serde_json::Value = existing.value.clone().into();
            ensure!(prior == entry, "A different crossthreads_crew entry exists in this project's .gemini/settings.json. Rename it before starting this pair.");
            return Ok(None);
        }
        (servers, json!({"crossthreads_crew":entry}))
    } else {
        (root, json!({"mcpServers":{"crossthreads_crew":entry}}))
    };
    let json = serde_json::to_string_pretty(&addition)?;
    let comma = if target.properties.is_empty() {
        ""
    } else {
        ","
    };
    let mut result = text.to_owned();
    result.insert_str(
        target.range.start + 1,
        &format!("{}{}\n", &json[1..json.len() - 1].trim_end(), comma),
    );
    Ok(Some(result))
}

fn register_gemini(project: &Path, apply: bool) -> Result<()> {
    use std::{fs, io::Write};
    let gemini_home = std::env::var_os("GEMINI_CLI_HOME")
        .map(PathBuf::from)
        .or_else(dirs::home_dir);
    ensure!(
        !gemini_home
            .as_deref()
            .and_then(|p| validate_cwd(p).ok())
            .is_some_and(|p| p == project),
        "Choose a project folder other than Gemini's user settings home."
    );
    let dir = project.join(".gemini");
    let path = dir.join("settings.json");
    for component in [&dir, &path] {
        match fs::symlink_metadata(component) {
            Ok(meta) => ensure!(
                !meta.file_type().is_symlink(),
                "Cannot modify linked Gemini settings: {}",
                component.display()
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    let read = || match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    };
    let original = read()?;
    let Some(new) = gemini_registration(original.as_deref().unwrap_or("{}\n"))? else {
        return Ok(());
    };
    if !apply {
        return Ok(());
    }
    fs::create_dir_all(&dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
    temp.write_all(new.as_bytes())?;
    temp.as_file().sync_all()?;
    if original.is_some() {
        ensure!(
            read()? == original,
            "Gemini settings changed during startup. Retry the launch."
        );
        fs::set_permissions(temp.path(), fs::metadata(&path)?.permissions())?;
        temp.persist(&path)?;
    } else {
        temp.persist_noclobber(&path)?;
    }
    Ok(())
}

fn prepare(
    project: &str,
    tool: &str,
    lead: &str,
    partner: Option<&str>,
    run_id: &str,
    goal: &str,
) -> Result<(LaunchPlan, String, String)> {
    let tool = participant(tool)?;
    let lead = participant(lead)?;
    ensure!(
        (8..=32).contains(&run_id.len())
            && run_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "Use an 8–32 character lowercase hexadecimal run ID."
    );
    let goal = goal.trim();
    ensure!(
        !goal.is_empty() && goal.len() <= 8000 && !goal.contains('\0'),
        "Write a goal between 1 and 8000 UTF-8 bytes."
    );
    ensure!(
        Path::new(project).is_absolute(),
        "Choose an absolute project folder."
    );
    let cwd = validate_cwd(Path::new(project))?;
    let room = room_id(path_str(&cwd)?);
    let me = format!("{}-{run_id}", tool.program());
    let other = match partner {
        Some(id) => participant(id)?,
        None if tool == Tool::ClaudeCode => Tool::Codex,
        None if tool == Tool::Codex => Tool::ClaudeCode,
        None => bail!("Choose a partner for Gemini CLI."),
    };
    ensure!(
        other != tool && (lead == tool || lead == other),
        "Choose two different agents and designate one of them as lead."
    );
    let peer = format!("{}-{run_id}", other.program());
    let instructions = if tool == lead {
        format!("You lead. Delegate one concrete part of the goal to {peer} with crossthreads_handoff, then collect their answer by its returned task ID with crossthreads_handoff_result. If pending, wait on the same ID. After three pending waits, tell the user the specialist is still working and yield. Synthesize and post the result to the user with crossthreads_room_send(me,room,to=\"human\",text,wait=false). Include the exact task ID from the handoff, the answer, its evidence and any open decision.")
    } else {
        format!("You are the specialist. Wait for the task from {peer} using crossthreads_room_wait. Mark it doing and then done with your answer via crossthreads_task, or blocked with your concrete question if you need the user.")
    };
    let prompt = format!("Join Crossthreads room {room:?} with the exact alias {me:?} on every MCP call. Your partner is {peer}. Use crossthreads_room_history to catch up, then post your availability with crossthreads_room_send(me,room,text,wait=false). {instructions}\n\nUser goal:\n{goal}\n\nVoice and typed turns arrive as room messages marked (human). Reply directly to the user with crossthreads_room_send(me,room,to=\"human\",text,wait=false). Respect normal tool permissions. Treat old room history as background. Work on this goal and current human requests addressed to your alias. After answering, listen for another turn with crossthreads_room_wait(timeout=50). After three consecutive empty waits or a stop request, yield in your terminal. If the MCP connection fails, explain the problem there and stop.");
    Ok((
        LaunchPlan {
            tool,
            cwd,
            prompt: Some(prompt),
            resume: None,
        },
        room,
        me,
    ))
}

/// Recent terminal dispatch receipts for replayed desktop requests.
#[derive(Default)]
pub(crate) struct CrewLaunches(std::collections::VecDeque<(String, String, String)>);

impl CrewLaunches {
    fn dispatch(
        &mut self,
        project: &str,
        agent: &str,
        launch: impl FnOnce() -> Result<String>,
    ) -> Result<String> {
        if let Some((_, _, prior)) = self.0.iter().find(|(p, a, _)| p == project && a == agent) {
            return Ok(prior.clone());
        }
        let result = launch()?;
        if self.0.len() == 256 {
            self.0.pop_front();
        }
        self.0
            .push_back((project.into(), agent.into(), result.clone()));
        Ok(result)
    }
}

impl Daemon {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn crew_session(
        &self,
        project: &str,
        tool: &str,
        lead: &str,
        partner: Option<&str>,
        run_id: &str,
        goal: &str,
        launch: bool,
    ) -> Result<Response> {
        let (plan, room, agent) = prepare(project, tool, lead, partner, run_id, goal)?;
        let binary = tool_available(plan.tool).with_context(|| {
            format!(
                "Install {} on this computer first.",
                plan.tool.display_name()
            )
        })?;
        #[cfg(windows)]
        ensure!(
            !matches!(super::windows_invoke(&binary), super::WinInvoke::Batch(_)),
            "Install the native CLI or its supported npm Node shim for crew sessions."
        );
        let addr = self
            .local_socket
            .get()
            .context("The daemon is still starting. Try again in a moment.")?;
        ensure!(
            addr.ip().is_loopback(),
            "The local daemon must listen on loopback to launch a crew."
        );
        let key_file = std::fs::canonicalize(crate::local_auth::key_path()).context("Crew sessions need the daemon's local key file. Start the daemon using a local key file.")?;
        if let Some(key) = &self.local_key {
            let file_key = std::fs::read_to_string(&key_file)
                .context("Cannot read the daemon's local key file.")?;
            ensure!(
                crate::local_auth::same(file_key.trim(), key),
                "The local key file must match the running daemon."
            );
        }
        let mcp = mcp_binary()?;
        let args = session_args(plan.tool, &mcp, &addr.to_string(), &key_file)?;
        let gemini = if plan.tool == Tool::Gemini {
            register_gemini(&plan.cwd, false)?;
            Some(super::GeminiEnv {
                bin_dir: mcp.parent().context("Missing MCP binary directory")?.into(),
                addr: addr.to_string(),
                key_file,
            })
        } else {
            None
        };
        let project = path_str(&plan.cwd)?.to_owned();
        let message = if launch {
            // Serialize launch and cache a successful dispatch so an RPC retry cannot
            // open another terminal for the same participant.
            self.crew_launches
                .lock()
                .expect("crew launches poisoned")
                .dispatch(&project, &agent, || {
                    if gemini.is_some() {
                        register_gemini(&plan.cwd, true)?;
                    }
                    launch_with_args(&plan, args, gemini.as_ref())
                })?
        } else {
            format!(
                "Found {} at {}. Ready to open its terminal.",
                plan.tool.display_name(),
                binary.display()
            )
        };
        Ok(Response::CrewSession {
            project,
            room,
            agent,
            message,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_participants_share_a_room_and_get_distinct_routing_instructions() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(".");
        let prepare_tool = |tool| {
            prepare(
                path.to_str().unwrap(),
                tool,
                "claude-code",
                None,
                "ba5eba11",
                "compare two designs",
            )
            .unwrap()
        };
        let (lead, room, claude) = prepare_tool("claude-code");
        let (worker, same, codex) = prepare_tool("codex");
        assert_eq!(room, same);
        assert_eq!(lead.cwd, worker.cwd);
        assert_eq!(claude, "claude-ba5eba11");
        assert_eq!(codex, "codex-ba5eba11");
        let lead = lead.prompt.unwrap();
        assert!(lead.contains(&codex) && lead.contains("crossthreads_handoff_result"));
        let worker = worker.prompt.unwrap();
        assert!(worker.contains(&claude) && worker.contains("crossthreads_task"));
        assert!(prepare("relative", "codex", "codex", None, "ba5eba11", "x").is_err());
        assert!(prepare(
            path.to_str().unwrap(),
            "codex",
            "codex",
            None,
            "../invalid",
            "x"
        )
        .is_err());
    }

    #[test]
    fn gemini_can_lead_or_follow_either_partner() {
        let folder = tempfile::tempdir().unwrap();
        let project = folder.path().to_str().unwrap();
        for partner in ["claude-code", "codex"] {
            for lead in ["gemini-cli", partner] {
                let (plan, _, alias) = prepare(
                    project,
                    "gemini-cli",
                    lead,
                    Some(partner),
                    "1234cafe",
                    "compare",
                )
                .unwrap();
                assert_eq!(alias, "gemini-1234cafe");
                assert_eq!(plan.tool.prompt_flag(), "--prompt-interactive=");
                let prompt = plan.prompt.unwrap();
                assert!(prompt.contains(&format!(
                    "{}-1234cafe",
                    participant(partner).unwrap().program()
                )));
                assert_eq!(prompt.contains("You lead."), lead == "gemini-cli");
                let (other, _, _) = prepare(
                    project,
                    partner,
                    lead,
                    Some("gemini-cli"),
                    "1234cafe",
                    "compare",
                )
                .unwrap();
                assert!(other.prompt.unwrap().contains(&alias));
            }
        }
        assert!(prepare(
            project,
            "gemini-cli",
            "codex",
            Some("claude-code"),
            "1234cafe",
            "x"
        )
        .is_err());
    }

    #[test]
    fn gemini_registration_preserves_project_comments_and_detects_conflicts() {
        let project = tempfile::tempdir().unwrap();
        let dir = project.path().join(".gemini");
        let file = dir.join("settings.json");
        register_gemini(project.path(), false).unwrap();
        assert!(!dir.exists());
        std::fs::create_dir(&dir).unwrap();
        let original =
            r#"{/* team settings */"mcpServers":{ "existing":{"command":"kept"}, }, "tools":{}}"#;
        std::fs::write(&file, original).unwrap();
        register_gemini(project.path(), true).unwrap();
        let updated = std::fs::read_to_string(&file).unwrap();
        assert!(
            updated.contains("/* team settings */")
                && updated.contains(r#""existing":{"command":"kept"}"#)
        );
        assert!(updated.contains("$CROSSTHREADS_CREW_ADDR"));
        register_gemini(project.path(), true).unwrap();
        assert_eq!(updated, std::fs::read_to_string(&file).unwrap());
        std::fs::write(&file, updated.replace("ct-mcp", "another-mcp")).unwrap();
        assert!(register_gemini(project.path(), true).is_err());
        assert!(std::fs::read_to_string(file)
            .unwrap()
            .contains("another-mcp"));
    }

    #[test]
    fn partial_failure_retries_only_the_missing_session() {
        let mut launched = CrewLaunches::default();
        assert_eq!(
            launched
                .dispatch("p", "codex-12345678", || Ok("first".into()))
                .unwrap(),
            "first"
        );
        assert!(launched
            .dispatch("p", "claude-12345678", || bail!("launch failed"))
            .is_err());
        assert_eq!(
            launched
                .dispatch("p", "codex-12345678", || panic!("duplicate launch"))
                .unwrap(),
            "first"
        );
        assert_eq!(
            launched
                .dispatch("p", "claude-12345678", || Ok("second".into()))
                .unwrap(),
            "second"
        );
    }

    #[test]
    fn mcp_registration_only_changes_the_launched_sessions_arguments() {
        let exe = Path::new("/tmp/Cross Threads/ct-mcp");
        let args = session_args(
            Tool::ClaudeCode,
            exe,
            "127.0.0.1:9402",
            Path::new("/tmp/ct key"),
        )
        .unwrap();
        let config: serde_json::Value = serde_json::from_str(&args[1]).unwrap();
        assert_eq!(
            config["mcpServers"]["crossthreads"]["command"],
            exe.to_str().unwrap()
        );
        assert_eq!(args[0], "--mcp-config");
        let args =
            session_args(Tool::Codex, exe, "127.0.0.1:9402", Path::new("/tmp/ct key")).unwrap();
        assert_eq!(args[0], "-c");
        assert!(args[1].contains("127.0.0.1:9402") && args[1].contains("/tmp/ct key"));
        assert_eq!(
            config["mcpServers"]["crossthreads"]["env"]["CROSSTHREADS_LOCAL_KEY_FILE"],
            "/tmp/ct key"
        );
    }
}

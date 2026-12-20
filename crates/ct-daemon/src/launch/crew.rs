//! Launch an interactive pair through the authenticated local desktop surface.
//! Agent aliases and task IDs distinguish concurrent runs in the same project.
use super::{
    is_executable, launch_with_args, path_str, tool_available, validate_cwd, LaunchPlan, Tool,
};
use crate::{
    protocol::{CrewMember, CrewSessionRequest},
    rooms::room_id,
    Daemon, Response,
};
use anyhow::{bail, ensure, Context, Result};
use std::path::{Path, PathBuf};

fn participant(id: &str) -> Result<Tool> {
    match id {
        "claude-code" => Ok(Tool::ClaudeCode),
        "codex" => Ok(Tool::Codex),
        "gemini-cli" => Ok(Tool::Gemini),
        "grok-build" => Ok(Tool::Grok),
        _ => bail!("Choose Claude Code, Codex, Gemini CLI or Grok Build for this project."),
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
        Tool::Gemini | Tool::Grok => vec![],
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
        &format!("{}{}\n", json[1..json.len() - 1].trim_end(), comma),
    );
    Ok(Some(result))
}

fn grok_registration(text: &str) -> Result<Option<String>> {
    use toml_edit::{Document, InlineTable, Item, Table, Value};
    let mut doc: Document = text
        .parse()
        .context("Cannot parse project .grok/config.toml")?;
    let servers = doc
        .entry("mcp_servers")
        .or_insert(Item::Table(Table::new()))
        .as_table_like_mut()
        .context("Grok mcp_servers must be a table.")?;
    let variables = [
        ("CROSSTHREADS_ADDR", "${CROSSTHREADS_CREW_ADDR}"),
        (
            "CROSSTHREADS_LOCAL_KEY_FILE",
            "${CROSSTHREADS_CREW_KEY_PATH}",
        ),
        ("CROSSTHREADS_LOCAL_KEY", ""),
    ];
    if let Some(existing) = servers.get("crossthreads_crew") {
        let prior = existing.as_table_like();
        let env = prior
            .and_then(|p| p.get("env"))
            .and_then(Item::as_table_like);
        let matches = prior.is_some_and(|p| {
            p.len() == 2 && p.get("command").and_then(Item::as_str) == Some("ct-mcp")
        }) && env.is_some_and(|map| {
            map.len() == variables.len()
                && variables
                    .iter()
                    .all(|(key, val)| map.get(key).and_then(Item::as_str) == Some(*val))
        });
        ensure!(matches, "A different crossthreads_crew entry exists in this project's .grok/config.toml. Rename it before starting this pair.");
        return Ok(None);
    }
    let mut env = InlineTable::new();
    for (key, val) in variables {
        env.insert(key, val.into());
    }
    let mut server = InlineTable::new();
    server.insert("command", "ct-mcp".into());
    server.insert("env", Value::InlineTable(env));
    servers.insert("crossthreads_crew", Item::Value(Value::InlineTable(server)));
    Ok(Some(doc.to_string()))
}

fn register_project_mcp(tool: Tool, project: &Path, apply: bool) -> Result<()> {
    use std::{fs, io::Write};
    let (folder, file, empty) = match tool {
        Tool::Gemini => (".gemini", "settings.json", "{}\n"),
        Tool::Grok => (".grok", "config.toml", ""),
        _ => bail!("Unexpected project-scoped participant"),
    };
    let dir = project.join(folder);
    let profile = if tool == Tool::Grok {
        std::env::var_os("GROK_HOME").map(PathBuf::from)
    } else {
        std::env::var_os("GEMINI_CLI_HOME").map(|p| PathBuf::from(p).join(folder))
    };
    for home in profile
        .into_iter()
        .chain(dirs::home_dir().map(|p| p.join(folder)))
    {
        ensure!(
            home != dir
                && !home
                    .canonicalize()
                    .ok()
                    .zip(dir.canonicalize().ok())
                    .is_some_and(|(a, b)| a == b),
            "Choose a project folder other than the agent's user settings home."
        );
    }
    let path = dir.join(file);
    for component in [&dir, &path] {
        match fs::symlink_metadata(component) {
            Ok(meta) => ensure!(
                !meta.file_type().is_symlink(),
                "Cannot modify linked project settings: {}",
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
    let text = original.as_deref().unwrap_or(empty);
    let new = if tool == Tool::Gemini {
        gemini_registration(text)?
    } else {
        grok_registration(text)?
    };
    let Some(new) = new else {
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
            "Project settings changed during startup. Retry the launch."
        );
        fs::set_permissions(temp.path(), fs::metadata(&path)?.permissions())?;
        temp.persist(&path)?;
    } else {
        temp.persist_noclobber(&path)?;
    }
    Ok(())
}

struct Routing {
    members: Vec<CrewMember>,
    me: String,
    lead: String,
}

fn routing(request: &CrewSessionRequest, tool: Tool, lead: Tool) -> Result<Routing> {
    let Some(members) = &request.roster else {
        ensure!(
            request.alias.is_none() && request.lead_alias.is_none(),
            "Custom aliases need a roster."
        );
        let other = match request.partner.as_deref() {
            Some(id) => participant(id)?,
            None if tool == Tool::ClaudeCode => Tool::Codex,
            None if tool == Tool::Codex => Tool::ClaudeCode,
            None => bail!("Choose a partner for {}.", tool.display_name()),
        };
        ensure!(
            other != tool && (lead == tool || lead == other),
            "Choose two different agents and designate one of them as lead."
        );
        let members = [tool, other]
            .into_iter()
            .map(|t| CrewMember {
                tool: t.program().into(),
                alias: t.program().into(),
                name: Some(t.display_name().into()),
            })
            .collect();
        return Ok(Routing {
            members,
            me: tool.program().into(),
            lead: lead.program().into(),
        });
    };
    ensure!(
        (1..=16).contains(&members.len()),
        "Choose between one and sixteen participants."
    );
    let mut aliases = std::collections::HashSet::new();
    for member in members {
        participant(&member.tool)?;
        let bytes = member.alias.as_bytes();
        let valid_alias = (1..=32).contains(&bytes.len())
            && bytes[0].is_ascii_lowercase()
            && bytes
                .iter()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'));
        ensure!(valid_alias, "Use 1–32 lowercase letters, digits, hyphens or underscores per routing alias, starting with a letter.");
        ensure!(
            bytes.len() + 1 + request.run_id.len() <= 64,
            "The alias and run ID together must fit the room’s 64-byte sender limit."
        );
        ensure!(
            aliases.insert(&member.alias),
            "Every participant needs a unique routing alias."
        );
        if let Some(name) = &member.name {
            ensure!(
                !name.trim().is_empty()
                    && name.chars().count() <= 120
                    && !name.chars().any(char::is_control),
                "Participant names must be 1–120 characters on one line."
            );
        }
    }
    let selected = |alias: Option<&str>, provider: &str| -> Result<String> {
        let matches: Vec<_> = members
            .iter()
            .filter(|m| m.tool == provider && (alias.is_none() || alias == Some(m.alias.as_str())))
            .collect();
        ensure!(
            matches.len() == 1,
            "Choose a unique alias in the roster for {provider}."
        );
        Ok(matches[0].alias.clone())
    };
    Ok(Routing {
        members: members.clone(),
        me: selected(request.alias.as_deref(), &request.tool)?,
        lead: selected(request.lead_alias.as_deref(), &request.lead)?,
    })
}

fn prepare(request: &CrewSessionRequest) -> Result<(LaunchPlan, String, String)> {
    let tool = participant(&request.tool)?;
    let lead = participant(&request.lead)?;
    let project = &request.project;
    let run_id = &request.run_id;
    ensure!(
        (8..=32).contains(&run_id.len())
            && run_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "Use an 8–32 character lowercase hexadecimal run ID."
    );
    let goal = request.goal.trim();
    ensure!(
        (request.voice_standby || request.rejoin || !goal.is_empty())
            && goal.len() <= 8000
            && !goal.contains('\0'),
        "Write a goal between 1 and 8000 UTF-8 bytes."
    );
    ensure!(
        Path::new(project).is_absolute(),
        "Choose an absolute project folder."
    );
    let cwd = validate_cwd(&crate::git_projects::checkout_root(Path::new(project))?)?;
    let room = room_id(path_str(&cwd)?);
    ensure!(
        request
            .expected_room
            .as_ref()
            .map_or(true, |expected| *expected == room),
        "This checkout now belongs to another project. Choose the project again."
    );
    let routes = routing(request, tool, lead)?;
    let address = |alias: &str| format!("{alias}-{run_id}");
    let me = address(&routes.me);
    let lead_address = address(&routes.lead);
    let roster = routes
        .members
        .iter()
        .map(|member| {
            serde_json::json!({
                "name": member.name.as_deref().unwrap_or(&member.alias),
                "room_alias": address(&member.alias),
                "provider": member.tool
            })
        })
        .collect::<Vec<_>>();
    let roster = serde_json::to_string(&roster)?;
    let instructions = if request.rejoin {
        "You are rejoining this room after being away. Messages may have arrived for you while you were gone. Read the recent history, then answer every human message addressed to you, or to everyone, that has no reply yet. Reply to requests addressed to your alias. If you lead and the human asks for work that needs a specialist, delegate it with crossthreads_handoff.".to_owned()
    } else if request.voice_standby {
        "You are joining a live voice call on standby. Announce your readiness once directly to the human, then immediately wait for a new addressed human message. There is no initial assignment. Historical messages and other agents' readiness announcements are background. Reply to requests addressed to your alias. Delegate only if the human explicitly asks you to coordinate work. If a new specialist handoff is explicitly addressed to you, reply to the lead with that task ID.".to_owned()
    } else if routes.members.len() == 1 {
        "You lead this solo session. Work on the goal directly and post your answer to the human. Remain available for follow-up questions.".into()
    } else if routes.me == routes.lead {
        let specialists = routes
            .members
            .iter()
            .filter(|m| m.alias != routes.lead)
            .map(|m| address(&m.alias))
            .collect::<Vec<_>>()
            .join(", ");
        format!("You lead. Assign each specialist ({specialists}) a distinct concrete part of the goal with crossthreads_handoff. For parallel code changes, instruct each specialist to use its own task worktree. Send all assignments before waiting. Collect each answer by its returned task ID with crossthreads_handoff_result. After three pending waits for a task, tell the user what is still pending. Synthesize the returned results and post to the human, including each exact task ID, the answer, evidence and any open decision.")
    } else {
        format!("You are a specialist. Wait for the task from {lead_address} using crossthreads_room_wait. For a task requiring code changes, first call crossthreads_worktree using the absolute project path as room and the assigned task ID, then verify the returned worktree path and branch before editing there. If the worktree cannot be prepared, report the blocker. Mark the task doing and then done with your answer via crossthreads_task, or blocked with your concrete question if you need the user.")
    };
    let engagement = if request.voice_standby || request.rejoin {
        format!("Use crossthreads_room_wait(me,room,timeout=50) now. {LISTEN}")
    } else {
        format!("User goal:\n{goal}\n\nWork on this goal and current human requests addressed to your alias. {LISTEN}")
    };
    let prompt = format!("Join Crossthreads room {room:?} with the exact alias {me:?} on every MCP call. This run's roster maps display names to routing IDs: {roster}. Use the exact display names in speech or replies to the human, and the room_alias values when using tools. The lead is {lead_address}. Use crossthreads_room_history to catch up, then post your availability with crossthreads_room_send(me,room,to=\"human\",text,wait=false). {instructions}\n\nVoice and typed turns arrive as room messages marked (human). Reply directly to the user with crossthreads_room_send(me,room,to=\"human\",text,wait=false). Use your own authorized connectors and normal tool permissions. Treat old room history as background. {engagement} If the MCP connection fails, explain the problem in your terminal and stop.");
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

/// How a crew member stays in the room between turns. Without this the
/// member would yield after a couple of minutes and miss the next message.
const LISTEN: &str = "After each answer, listen for the next turn with crossthreads_room_wait(me,room,timeout=50). Keep listening across empty waits for up to 30 idle minutes (36 full empty waits); reset the idle counter whenever you receive an addressed human turn. When the idle time runs out or the human asks you to stop, tell the human you are stepping away and can be started again from the project, using crossthreads_room_send(me,room,to=\"human\",text,wait=false), then yield in your terminal.";

/// Recent terminal dispatch receipts for replayed desktop requests.
#[derive(Default)]
pub(crate) struct CrewLaunches(std::collections::VecDeque<(String, String, String)>);

impl CrewLaunches {
    /// Forget an earlier launch so a member who went away can be opened again.
    fn forget(&mut self, project: &str, agent: &str) {
        self.0.retain(|(p, a, _)| !(p == project && a == agent));
    }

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
    pub(crate) fn crew_session(&self, request: &CrewSessionRequest) -> Result<Response> {
        let (mut plan, room, agent) = prepare(request)?;
        if let (Some(prompt), Some(hint)) = (plan.prompt.as_mut(), self.grok_handoff_hint(&room)?) {
            prompt.push('\n');
            prompt.push_str(&hint);
        }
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
        let crew_env = if matches!(plan.tool, Tool::Gemini | Tool::Grok) {
            register_project_mcp(plan.tool, &plan.cwd, false)?;
            Some(super::CrewEnv {
                bin_dir: mcp.parent().context("Missing MCP binary directory")?.into(),
                addr: addr.to_string(),
                key_file,
            })
        } else {
            None
        };
        let project = path_str(&plan.cwd)?.to_owned();
        let message = if request.launch {
            // Serialize launch and cache a successful dispatch so an RPC retry cannot
            // open another terminal for the same participant.
            let mut launches = self.crew_launches.lock().expect("crew launches poisoned");
            if request.rejoin {
                launches.forget(&project, &agent);
            }
            launches.dispatch(&project, &agent, || {
                if crew_env.is_some() {
                    register_project_mcp(plan.tool, &plan.cwd, true)?;
                }
                launch_with_args(&plan, args, crew_env.as_ref())
            })?
        } else {
            format!(
                "Found {} at {}. Ready to open its terminal.",
                plan.tool.display_name(),
                binary.display()
            )
        };
        if request.launch {
            self.crew_folder_selection(&room, &project, true)?;
            self.remember_agent_tools(&room, &[(agent.clone(), &request.tool)])?;
        }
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
    fn checkout() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git")
            .arg("init")
            .arg("--quiet")
            .arg(dir.path())
            .status()
            .unwrap()
            .success());
        dir
    }

    fn legacy(
        project: &str,
        tool: &str,
        lead: &str,
        partner: Option<&str>,
        run_id: &str,
        goal: &str,
    ) -> Result<(LaunchPlan, String, String)> {
        super::prepare(&CrewSessionRequest {
            voice_standby: false,
            rejoin: false,
            expected_room: None,
            project: project.into(),
            tool: tool.into(),
            lead: lead.into(),
            partner: partner.map(Into::into),
            run_id: run_id.into(),
            goal: goal.into(),
            launch: false,
            roster: None,
            alias: None,
            lead_alias: None,
        })
    }

    #[test]
    fn voice_standby_waits_for_a_human_in_both_roles() {
        let folder = checkout();
        let mut req: CrewSessionRequest = serde_json::from_value(serde_json::json!({
            "project":folder.path(), "tool":"claude-code", "lead":"claude-code",
            "run_id":"1234cafe", "launch":false, "voice_standby":true
        }))
        .unwrap();
        for tool in ["claude-code", "codex"] {
            req.tool = tool.into();
            let prompt = super::prepare(&req).unwrap().0.prompt.unwrap();
            assert!(prompt.contains("no initial assignment") && prompt.contains("30 idle minutes"));
            assert!(!prompt.contains("After three consecutive") && !prompt.contains("User goal:"));
        }
        req.voice_standby = false;
        assert!(super::prepare(&req).is_err());
    }

    #[test]
    fn members_keep_listening_and_can_rejoin_without_a_goal() {
        let folder = checkout();
        let mut req: CrewSessionRequest = serde_json::from_value(serde_json::json!({
            "project":folder.path(), "tool":"claude-code", "lead":"claude-code",
            "run_id":"1234cafe", "launch":false, "goal":"Summarize changes"
        }))
        .unwrap();
        let prompt = super::prepare(&req).unwrap().0.prompt.unwrap();
        assert!(prompt.contains("30 idle minutes") && prompt.contains("stepping away"));
        assert!(!prompt.contains("After three consecutive"));
        req.goal.clear();
        assert!(super::prepare(&req).is_err());
        req.rejoin = true;
        let (plan, _, agent) = super::prepare(&req).unwrap();
        let prompt = plan.prompt.unwrap();
        assert!(prompt.contains("rejoining this room") && prompt.contains("30 idle minutes"));
        assert!(!prompt.contains("User goal:"));
        assert!(agent.ends_with("-1234cafe"));
    }

    #[test]
    fn a_forgotten_launch_can_be_dispatched_again() {
        let mut launches = super::CrewLaunches::default();
        let first = launches
            .dispatch("/p", "claudy-1", || Ok("opened".into()))
            .unwrap();
        let replay = launches
            .dispatch("/p", "claudy-1", || Ok("again".into()))
            .unwrap();
        assert_eq!((first.as_str(), replay.as_str()), ("opened", "opened"));
        launches.forget("/p", "claudy-1");
        assert_eq!(
            launches
                .dispatch("/p", "claudy-1", || Ok("again".into()))
                .unwrap(),
            "again"
        );
    }

    #[test]
    fn launch_resolves_nested_working_folder_and_rejects_wrong_project() {
        let folder = checkout();
        let sub = folder.path().join("src");
        std::fs::create_dir(&sub).unwrap();
        let mut request: CrewSessionRequest = serde_json::from_value(serde_json::json!({
            "project": sub, "tool": "codex", "lead": "codex",
            "run_id": "1234cafe", "launch": true, "goal": "Summarize changes"
        }))
        .unwrap();
        let (plan, room, _) = prepare(&request).unwrap();
        assert_eq!(plan.cwd, validate_cwd(folder.path()).unwrap());
        request.expected_room = Some(room);
        assert!(prepare(&request).is_ok());
        request.expected_room = Some("github.com/another/repository".into());
        assert!(prepare(&request).is_err());
        let plain = tempfile::tempdir().unwrap();
        request.project = plain.path().display().to_string();
        request.expected_room = None;
        assert!(prepare(&request).is_err());
        assert!(!plain.path().join(".git").exists());
    }

    #[test]
    fn crew_request_accepts_legacy_and_named_wire_shapes() {
        use crate::protocol::Request;
        let project = checkout();
        let mut payload = serde_json::json!({
            "op": "crew_session", "project": project.path(), "tool": "codex", "lead": "codex",
            "run_id": "1234cafe", "launch": false, "goal": "Summarize open tasks"
        });
        for named in [false, true] {
            if named {
                payload["roster"] =
                    serde_json::json!([{"tool":"codex","alias":"design","name":"李"}]);
                payload["alias"] = "design".into();
            }
            let request: Request = serde_json::from_value(payload.clone()).unwrap();
            let encoded = serde_json::to_value(&request).unwrap();
            assert_eq!(encoded["op"], "crew_session");
            let Request::CrewSession(crew) = request else {
                panic!("wrong op")
            };
            let (_, _, agent) = super::prepare(&crew).unwrap();
            assert_eq!(
                agent,
                if named {
                    "design-1234cafe"
                } else {
                    "codex-1234cafe"
                }
            );
        }
    }

    #[test]
    fn named_rosters_spawn_distinct_instances_and_handle_solo_work() {
        let dir = checkout();
        let mut req: CrewSessionRequest = serde_json::from_value(serde_json::json!({
            "project": dir.path(), "tool": "codex", "lead": "codex", "run_id": "abc12345",
            "launch": false, "goal": "Review release", "alias": "design", "lead_alias": "design",
            "roster": [
                {"tool":"codex","alias":"design","name":"Élodie 李"},
                {"tool":"codex","alias":"qa","name":"QA teammate"},
                {"tool":"gemini-cli","alias":"docs"}
            ]
        }))
        .unwrap();
        let (plan, _, alias) = super::prepare(&req).unwrap();
        let prompt = plan.prompt.unwrap();
        assert_eq!(alias, "design-abc12345");
        assert!(
            prompt.contains("Élodie 李")
                && prompt.contains("qa-abc12345")
                && prompt.contains("docs-abc12345")
        );
        req.alias = Some("qa".into());
        let (plan, _, alias) = super::prepare(&req).unwrap();
        assert_eq!(alias, "qa-abc12345");
        assert!(plan
            .prompt
            .unwrap()
            .contains("Wait for the task from design-abc12345"));
        req.alias = None;
        assert!(super::prepare(&req).is_err());
        req.roster.as_mut().unwrap().truncate(1);
        let (plan, _, _) = super::prepare(&req).unwrap();
        assert!(plan.prompt.unwrap().contains("solo session"));
        let duplicate = req.roster.as_ref().unwrap()[0].clone();
        req.roster.as_mut().unwrap().push(duplicate);
        assert!(super::prepare(&req).is_err());
    }

    #[test]
    fn both_participants_share_a_room_and_get_distinct_routing_instructions() {
        let folder = checkout();
        let path = folder.path().join(".");
        let prepare_tool = |tool| {
            legacy(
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
        assert!(legacy("relative", "codex", "codex", None, "ba5eba11", "x").is_err());
        assert!(legacy(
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
        let folder = checkout();
        let project = folder.path().to_str().unwrap();
        for partner in ["claude-code", "codex"] {
            for lead in ["gemini-cli", partner] {
                let (plan, _, alias) = legacy(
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
                let (other, _, _) = legacy(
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
        assert!(legacy(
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
        let project = checkout();
        let dir = project.path().join(".gemini");
        let file = dir.join("settings.json");
        register_project_mcp(Tool::Gemini, project.path(), false).unwrap();
        assert!(!dir.exists());
        std::fs::create_dir(&dir).unwrap();
        let original =
            r#"{/* team settings */"mcpServers":{ "existing":{"command":"kept"}, }, "tools":{}}"#;
        std::fs::write(&file, original).unwrap();
        register_project_mcp(Tool::Gemini, project.path(), true).unwrap();
        let updated = std::fs::read_to_string(&file).unwrap();
        assert!(
            updated.contains("/* team settings */")
                && updated.contains(r#""existing":{"command":"kept"}"#)
        );
        assert!(updated.contains("$CROSSTHREADS_CREW_ADDR"));
        register_project_mcp(Tool::Gemini, project.path(), true).unwrap();
        assert_eq!(updated, std::fs::read_to_string(&file).unwrap());
        std::fs::write(&file, updated.replace("ct-mcp", "another-mcp")).unwrap();
        assert!(register_project_mcp(Tool::Gemini, project.path(), true).is_err());
        assert!(std::fs::read_to_string(file)
            .unwrap()
            .contains("another-mcp"));
    }

    #[test]
    fn grok_joins_either_role_and_keeps_existing_settings() {
        let dir = checkout();
        let project = dir.path().to_str().unwrap();
        for partner in ["claude-code", "codex", "gemini-cli"] {
            for lead in ["grok-build", partner] {
                let (plan, _, alias) = legacy(
                    project,
                    "grok-build",
                    lead,
                    Some(partner),
                    "cafed123",
                    "compare",
                )
                .unwrap();
                assert_eq!(alias, "grok-cafed123");
                assert_eq!(
                    plan.prompt.unwrap().contains("You lead."),
                    lead == "grok-build"
                );
            }
        }
        let first = grok_registration("# Existing settings\n[ui]\nsimple_mode = true\n")
            .unwrap()
            .unwrap();
        assert!(
            first.contains("# Existing settings") && first.contains("${CROSSTHREADS_CREW_ADDR}")
        );
        assert!(grok_registration(&first).unwrap().is_none());
        assert!(grok_registration(&first.replace("ct-mcp", "different")).is_err());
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

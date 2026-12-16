//! Read local Git evidence from a task's own checkout.
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{anyhow, ensure, Context, Result};
use serde::{Deserialize, Serialize};

use super::{git, room_id, valid_task_id, worktree_dir};
use crate::{Daemon, Response};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskChanges {
    pub room: String,
    pub id: String,
    pub task: ct_store::RoomTask,
    pub project: Option<String>,
    pub worktree: Option<String>,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub base: Option<String>,
    pub base_source: Option<String>,
    pub dirty: bool,
    pub commit_author: Option<String>,
    pub reviews: Vec<ct_store::reviews::WorkspaceReview>,
    pub files: Vec<String>,
    pub diff: String,
    pub truncated: bool,
}

// Streaming the preview avoids buffering a complete patch to truncate it.
fn git_preview(dir: &Path, args: &[&str], limit: usize) -> Result<(Vec<u8>, bool)> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut output = Vec::new();
    let read = child
        .stdout
        .take()
        .context("Git output unavailable")?
        .take(limit as u64 + 1)
        .read_to_end(&mut output);
    let truncated = output.len() > limit;
    if truncated || read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    read?;
    ensure!(
        truncated || status.success(),
        "Git could not read the worktree changes."
    );
    output.truncate(limit);
    Ok((output, truncated))
}

fn git_path(dir: &Path, query: &str) -> Result<PathBuf> {
    let path = git(dir, &["rev-parse", query]).map_err(|e| anyhow!("{e}"))?;
    Ok(std::fs::canonicalize(dir.join(path))?)
}

// A fresh browser may know only the repository ID. Recover the owning checkout
// from Git's local worktree registrations, including linked project checkouts.
pub(crate) fn registered_project(task: &ct_store::RoomTask, device: &str) -> Option<PathBuf> {
    if task.worktree_device != device {
        return None;
    }
    let path = Path::new(&task.worktree);
    let base = super::worktree_base()?.canonicalize().ok()?;
    let actual = path.canonicalize().ok()?;
    if actual.parent()?.parent()? != base || actual.file_name()?.to_str()? != task.id {
        return None;
    }
    let list = git(&actual, &["worktree", "list", "--porcelain", "-z"]).ok()?;
    list.split('\0')
        .filter_map(|field| field.strip_prefix("worktree "))
        .map(PathBuf::from)
        .find(|root| worktree_dir(root, &task.id).as_deref() == Some(path))
}

impl Daemon {
    pub(crate) fn task_changes(
        &self,
        room: &str,
        id: &str,
        project: Option<&str>,
        create: bool,
        open: bool,
    ) -> Result<Response> {
        ensure!(valid_task_id(id), "Invalid task ID.");
        let task = self.read_lock().task(id)?.context("Task missing.")?;
        let supplied_room = Path::new(room);
        let direct_checkout = supplied_room
            .is_absolute()
            .then(|| supplied_room.to_path_buf());
        let room = room_id(room);
        ensure!(task.room == room, "Task belongs to another room.");
        let selected = project
            .map(PathBuf::from)
            .or(direct_checkout)
            .or_else(|| registered_project(&task, &self.device_name()))
            .or_else(|| self.room_folder(&room))
            .or_else(|| {
                room.strip_prefix(ct_core::repo::PATH_PREFIX)
                    .map(PathBuf::from)
                    .filter(|p| p.is_dir())
            });
        let mut evidence = TaskChanges {
            room: room.clone(),
            id: id.into(),
            task,
            project: None,
            worktree: None,
            branch: None,
            head: None,
            base: None,
            base_source: None,
            reviews: self.read_lock().workspace_reviews(&room, id)?,
            dirty: false,
            commit_author: None,
            files: vec![],
            diff: String::new(),
            truncated: false,
        };
        let Some(selected) = selected else {
            ensure!(
                !create && !open,
                "Choose the local Git checkout for this room."
            );
            return Ok(Response::TaskChanges(evidence));
        };
        ensure!(
            selected.is_absolute(),
            "Choose an absolute local checkout path."
        );
        let root =
            git_path(&selected, "--show-toplevel").context("Choose a local Git checkout.")?;
        let root_s = root.to_str().context("Checkout path must be UTF-8.")?;
        ensure!(
            room_id(root_s) == room,
            "The checkout belongs to another room."
        );
        // A project can have several published checkout branches. Use the
        // checkout that owns this task within the same Git registration.
        let root = registered_project(&evidence.task, &self.device_name())
            .filter(|owner| {
                owner != &root
                    && git_path(owner, "--git-common-dir").is_ok_and(|common| {
                        git_path(&root, "--git-common-dir").is_ok_and(|selected| selected == common)
                    })
            })
            .unwrap_or(root);
        let root_s = root.to_str().context("Checkout path must be UTF-8.")?;
        evidence.project = Some(root_s.into());
        let path = worktree_dir(&root, id).context("Worktree folder unavailable.")?;
        if create && !path.join(".git").exists() {
            let message = self.room_worktree("human", root_s, id, false)?;
            ensure!(path.join(".git").exists(), "{message}");
            evidence.task = self.read_lock().task(id)?.context("Task missing.")?;
        }
        if !path.join(".git").exists() {
            ensure!(!open, "Create the task worktree before revealing it.");
            return Ok(Response::TaskChanges(evidence));
        }
        let path = std::fs::canonicalize(path)?;
        ensure!(
            path != root
                && git_path(&path, "--show-toplevel")? == path
                && git_path(&path, "--git-common-dir")? == git_path(&root, "--git-common-dir")?,
            "The task worktree does not match this Git repository."
        );
        if open {
            ensure!(
                crate::open_in_file_manager(path.to_str().context("Worktree path must be UTF-8")?),
                "Could not reveal the task worktree."
            );
        }
        evidence.worktree = Some(path.to_string_lossy().into_owned());
        evidence.branch = git(&path, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok();
        let head =
            git(&path, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|e| anyhow!("{e}"))?;
        let (base, source) = match git(
            &root,
            &[
                "rev-parse",
                "--verify",
                &format!("refs/crossthreads/bases/{id}^{{commit}}"),
            ],
        ) {
            Ok(base) => (base, "worktree_creation"),
            Err(_) => (
                git(&root, &["merge-base", "HEAD", &head]).map_err(|_| {
                    anyhow!("No shared baseline exists for this legacy task worktree.")
                })?,
                "merge_base",
            ),
        };
        let (diff, cut) = git_preview(
            &path,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                &base,
                "--",
            ],
            96 * 1024,
        )?;
        evidence.diff = String::from_utf8_lossy(&diff).into_owned();
        evidence.truncated = cut;
        for args in [
            &[
                "diff",
                "--no-ext-diff",
                "--no-renames",
                "--name-only",
                "-z",
                &base,
                "--",
            ][..],
            &["ls-files", "--others", "--exclude-standard", "-z", "--"][..],
        ] {
            let (raw, cut) = git_preview(&path, args, 64 * 1024)?;
            evidence.truncated |= cut;
            // A partial final filename is omitted when the process reached its byte limit.
            for filename in raw
                .split_inclusive(|b| *b == 0)
                .filter_map(|p| p.strip_suffix(&[0]))
            {
                if evidence.files.len() == 256 {
                    evidence.truncated = true;
                    break;
                }
                evidence
                    .files
                    .push(String::from_utf8_lossy(filename).into_owned());
            }
        }
        evidence.files.sort();
        evidence.files.dedup();
        evidence.dirty = !git_preview(
            &path,
            &["status", "--porcelain=v1", "--untracked-files=normal"],
            256,
        )?
        .0
        .is_empty();
        evidence.commit_author = git(&path, &["show", "-s", "--format=%an", &head]).ok();
        evidence.head = Some(head);
        evidence.base = Some(base);
        evidence.base_source = Some(source.into());
        Ok(Response::TaskChanges(evidence))
    }
}

impl Daemon {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn request_workspace_review(
        &self,
        room: &str,
        task: &str,
        project: Option<&str>,
        reviewer: &str,
        expected_head: &str,
        expected_base: &str,
        request: &str,
    ) -> Result<Response> {
        let reviewer = reviewer.trim().to_lowercase();
        ensure!(
            !reviewer.is_empty()
                && reviewer.len() <= 200
                && !reviewer.chars().any(char::is_whitespace)
                && reviewer != "human"
                && reviewer != "you",
            "Choose a reviewer agent."
        );
        ensure!(
            !request.is_empty() && request.len() <= 128,
            "Invalid review request ID."
        );
        let Response::TaskChanges(mut evidence) =
            self.task_changes(room, task, project, false, false)?
        else {
            unreachable!()
        };
        ensure!(
            !evidence.dirty
                && evidence.worktree.is_some()
                && evidence.head.as_deref() == Some(expected_head)
                && evidence.base.as_deref() == Some(expected_base),
            "The checkout changed. Commit your edits and refresh before requesting review."
        );
        ensure!(
            evidence.branch.as_deref() == Some(&format!("ct/{task}")),
            "Review requires the task's branch."
        );
        let path = evidence.worktree.as_deref().unwrap_or_default();
        let message = self.write_lock().crew_transaction(|store| {
            let (id,created) = store.start_workspace_review(&evidence.room,task,expected_head,expected_base,&reviewer,&evidence.task.owner,request)?;
            if !created { return Ok(None); }
            let text = format!("Review task {task}: {}. Read the committed changes from {expected_base} to {expected_head} in {path}. Task branch: ct/{task}. State any blockers. Send your decision to human using crossthreads_room_send with your assigned alias. Start with exactly one decision line:\nAPPROVE {id} {expected_head} {task}\nor\nREQUEST_CHANGES {id} {expected_head} {task}\nThen explain the evidence on subsequent lines.", evidence.task.title);
            Ok(Some(store.room_post(&evidence.room,"you",&text,Some(&reviewer),true,super::now())?))
        })?;
        if let Some(id) = message {
            self.rooms_changed();
            self.relay(id);
            self.sync_soon();
        }
        evidence.reviews = self.read_lock().workspace_reviews(&evidence.room, task)?;
        Ok(Response::TaskChanges(evidence))
    }
}

impl Daemon {
    pub(crate) fn assign_workspace(
        &self,
        room: &str,
        id: &str,
        project: Option<&str>,
        owner: &str,
        request: &str,
    ) -> Result<Response> {
        ensure!(
            !request.is_empty() && request.len() <= 128,
            "Invalid assignment request ID."
        );
        let owner = owner.trim().to_lowercase();
        ensure!(
            !owner.is_empty()
                && owner.len() <= 200
                && !owner.chars().any(char::is_whitespace)
                && !owner.contains('/'),
            "Choose a native coding agent to work in the checkout."
        );
        let Response::TaskChanges(mut evidence) =
            self.task_changes(room, id, project, false, false)?
        else {
            unreachable!()
        };
        let path = evidence
            .worktree
            .as_deref()
            .context("Create this task's worktree first.")?;
        let branch = evidence
            .branch
            .as_deref()
            .context("Select the task branch before delegating.")?;
        ensure!(
            branch == format!("ct/{id}"),
            "Check out the task's own branch before delegating."
        );
        let key = format!("workspace_assignment/{request}");
        let fingerprint = serde_json::to_string(&(&evidence.room, id, &owner, path, branch))?;
        let device = self.device_name();
        let receipt=self.write_lock().crew_transaction(|store| {
            if let Some(saved)=store.meta_get(&key)? {
                ensure!(saved==fingerprint,"Assignment request ID was already used."); return Ok(None);
            }
            let task=store.change_task(id,&ct_store::TaskChange { owner:Some(&owner),..Default::default() },&device,super::ms())?.context("Task missing.")?;
            let text=format!("Task {id} for you: {}\n{}\nWork in {path} on branch {branch}. Confirm the checkout before editing. Return your changes and checks under task {id} using crossthreads_task.",task.title,task.brief);
            let msg=store.room_post(&evidence.room,"you",&text,Some(&owner),true,super::now())?;
            store.meta_set(&key,&fingerprint)?; Ok(Some(msg))
        })?;
        if let Some(msg) = receipt {
            self.rooms_changed();
            self.relay(msg);
            self.sync_soon();
        }
        evidence.task = self.read_lock().task(id)?.context("Task missing.")?;
        Ok(Response::TaskChanges(evidence))
    }
}

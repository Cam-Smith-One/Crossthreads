//! Read-only GitHub evidence for a task's local checkout.
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::{rooms::room_id, Daemon, Response};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Evidence {
    pub branch: String,
    pub commit: String,
    pub status: String,
    pub message: String,
    pub pr: Option<PullRequest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub draft: bool,
    pub head_sha: String,
    pub head_branch: String,
    pub stale: bool,
    pub review_decision: String,
    pub checks: Vec<Check>,
    pub comments: Vec<Comment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    pub state: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub path: Option<String>,
    pub line: Option<u64>,
    pub url: String,
    pub kind: String,
    pub outdated: bool,
}

fn unavailable(branch: &str, commit: &str, status: &str, message: &str) -> Evidence {
    Evidence {
        branch: branch.into(),
        commit: commit.into(),
        status: status.into(),
        message: message.into(),
        pr: None,
    }
}

fn git(path: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

fn gh(path: &Path, args: &[&str]) -> std::io::Result<Output> {
    Command::new(crate::git_projects::github_cli())
        .args(args)
        .current_dir(path)
        .env_remove("GH_REPO")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::null())
        .output()
}

fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

fn safe_url(value: &Value, key: &str) -> String {
    value[key]
        .as_str()
        .and_then(|raw| Url::parse(raw).ok())
        .filter(|u| {
            matches!(u.scheme(), "https" | "http")
                && u.host_str().is_some()
                && u.username().is_empty()
                && u.password().is_none()
        })
        .map(String::from)
        .unwrap_or_default()
}

fn parse_check(value: &Value) -> Check {
    let raw = ["conclusion", "state", "status"]
        .iter()
        .filter_map(|k| value[*k].as_str())
        .find(|s| !s.is_empty())
        .unwrap_or("");
    let state = match raw {
        "SUCCESS" => "passed",
        "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE"
        | "STALE" => "failed",
        "SKIPPED" => "skipped",
        "NEUTRAL" | "COMPLETED" => "neutral",
        _ => "pending",
    };
    let legacy = value["context"].is_string();
    Check {
        name: string(value, if legacy { "context" } else { "name" }),
        state: state.into(),
        url: safe_url(value, if legacy { "targetUrl" } else { "detailsUrl" }),
    }
}

fn parse_comment(value: &Value, kind: &str) -> Option<Comment> {
    let body = value["body"].as_str()?.trim();
    if body.is_empty() {
        return None;
    }
    let inline = kind == "inline";
    let id = value["id"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| value["id"].as_u64().map(|n| n.to_string()))?;
    let line = value["line"].as_u64();
    Some(Comment {
        id: format!("{kind}:{id}"),
        author: value[if inline { "user" } else { "author" }]["login"]
            .as_str()
            .unwrap_or("ghost")
            .into(),
        body: body.into(),
        path: value["path"].as_str().map(str::to_owned),
        line: line.or_else(|| value["original_line"].as_u64()),
        outdated: inline && line.is_none() && value["original_line"].is_u64(),
        url: safe_url(value, if inline { "html_url" } else { "url" }),
        kind: kind.into(),
    })
}

fn github_repo(path: &Path, branch: &str) -> Option<String> {
    let remote = git(
        path,
        &["config", "--get", &format!("branch.{branch}.pushRemote")],
    )
    .or_else(|| git(path, &["config", "--get", "remote.pushDefault"]))
    .or_else(|| {
        git(
            path,
            &["config", "--get", &format!("branch.{branch}.remote")],
        )
        .filter(|r| r != ".")
    })
    .unwrap_or_else(|| "origin".into());
    let raw = git(path, &["remote", "get-url", "--", &remote])?;
    let key = ct_core::repo::normalize_remote(&raw)?;
    let slug = key
        .strip_prefix("github.com/")
        .or_else(|| key.strip_prefix("ssh.github.com/"))?;
    let (owner, name) = slug.split_once('/')?;
    (crate::git_projects::valid_name(owner) && crate::git_projects::valid_name(name))
        .then(|| slug.to_owned())
}

fn pr_base(pr_url: &str, number: u64) -> Option<String> {
    let u = Url::parse(pr_url).ok()?;
    let path = u.path_segments()?.collect::<Vec<_>>();
    if u.scheme() != "https"
        || u.host_str() != Some("github.com")
        || path.len() != 4
        || !crate::git_projects::valid_name(path[0])
        || !crate::git_projects::valid_name(path[1])
        || path[2] != "pull"
        || path[3] != number.to_string()
    {
        return None;
    }
    Some(format!("{}/{}", path[0], path[1]))
}

fn matches_head(v: &Value, repo: &str, branch: &str) -> bool {
    let head = format!(
        "{}/{}",
        string(&v["headRepositoryOwner"], "login"),
        string(&v["headRepository"], "name")
    );
    head.eq_ignore_ascii_case(repo) && v["headRefName"].as_str() == Some(branch)
}

/// Teams often reuse a branch for several PRs. gh defaults to the latest
/// one; for a closed PR, look for an exact historical head before displaying
/// a stale result. Keep an active PR visible when the local branch advances.
fn exact_closed_pr(
    path: &Path,
    current: &Value,
    repo: &str,
    branch: &str,
    commit: &str,
    fields: &str,
) -> Option<Value> {
    if current["state"] == "OPEN" || current["headRefOid"] == commit {
        return None;
    }
    let base = pr_base(current["url"].as_str()?, current["number"].as_u64()?)?;
    let candidates = gh(
        path,
        &[
            "pr",
            "list",
            "--repo",
            &base,
            "--state",
            "all",
            "--head",
            branch,
            "--limit",
            "100",
            "--json",
            "number,headRefOid,headRefName,headRepository,headRepositoryOwner",
        ],
    )
    .ok()?;
    if !candidates.status.success() {
        return None;
    }
    let list: Vec<Value> = serde_json::from_slice(&candidates.stdout).ok()?;
    let exact = list
        .iter()
        .find(|pr| pr["headRefOid"] == commit && matches_head(pr, repo, branch))?;
    let number = exact["number"].as_u64()?.to_string();
    let out = gh(
        path,
        &["pr", "view", &number, "--repo", &base, "--json", fields],
    )
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let detail: Value = serde_json::from_slice(&out.stdout).ok()?;
    (detail["headRefOid"] == commit && matches_head(&detail, repo, branch)).then_some(detail)
}

fn inspect(path: &Path, task_branch: &str) -> Result<Evidence> {
    let commit = git(path, &["rev-parse", "--verify", "HEAD"]).unwrap_or_default();
    let branch = git(path, &["symbolic-ref", "-q", "--short", "HEAD"]).unwrap_or_default();
    let missing = |status: &str, message: &str| unavailable(&branch, &commit, status, message);
    if commit.is_empty() {
        return Ok(missing("no_git", "This folder has no readable Git commit."));
    }
    if branch.is_empty() {
        return Ok(missing(
            "detached",
            "This checkout is on a detached HEAD. Select the task branch to see its pull request.",
        ));
    }
    if !task_branch.is_empty() && task_branch != branch {
        return Ok(missing(
            "unavailable",
            &format!(
                "The task uses branch {task_branch}. Its checkout currently has {branch} selected."
            ),
        ));
    }
    let Some(repo) = github_repo(path, &branch) else {
        return Ok(missing(
            "unavailable",
            "The branch has no identifiable github.com remote.",
        ));
    };
    let fields = "number,title,url,state,isDraft,headRefOid,headRefName,headRepository,headRepositoryOwner,reviewDecision,statusCheckRollup,comments,reviews";
    let out = match gh(path, &["pr", "view", "--json", fields]) {
        Ok(out) => out,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(missing(
                "no_gh",
                "Install GitHub CLI and sign in to load pull-request evidence.",
            ))
        }
        Err(_) => return Ok(missing("unavailable", "GitHub CLI could not start.")),
    };
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr).to_lowercase();
        if why.contains("no pull request") {
            return Ok(missing(
                "no_pr",
                "No pull request was found for this branch.",
            ));
        }
        return Ok(missing("unavailable","GitHub could not load this branch’s pull request. Check gh auth status and repository access."));
    }
    let v: Value = serde_json::from_slice(&out.stdout)?;
    if !matches_head(&v, &repo, &branch) {
        return Ok(missing(
            "no_pr",
            "The returned pull request belongs to a different head repository or branch.",
        ));
    }
    let v = exact_closed_pr(path, &v, &repo, &branch, &commit, fields).unwrap_or(v);
    let number = v["number"]
        .as_u64()
        .context("GitHub returned no PR number.")?;
    let url = safe_url(&v, "url");
    let base = pr_base(&url, number).context("GitHub returned an unexpected pull-request URL.")?;
    let sha = string(&v, "headRefOid");
    ensure!(!sha.is_empty(), "GitHub returned no PR head commit.");
    let stale = !sha.eq_ignore_ascii_case(&commit);
    let checks: Vec<_> = v["statusCheckRollup"]
        .as_array()
        .into_iter()
        .flatten()
        .map(parse_check)
        .collect();
    let mut comments = Vec::new();
    for (key, kind) in [("comments", "conversation"), ("reviews", "review")] {
        comments.extend(
            v[key]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|comment| parse_comment(comment, kind)),
        );
    }
    let endpoint =
        format!("repos/{base}/pulls/{number}/comments?sort=created&direction=desc&per_page=100");
    let inline = gh(
        path,
        &[
            "api",
            "--method",
            "GET",
            "--hostname",
            "github.com",
            &endpoint,
        ],
    )
    .ok()
    .filter(|r| r.status.success())
    .and_then(|r| serde_json::from_slice::<Vec<Value>>(&r.stdout).ok());
    let mut notes = Vec::new();
    if stale {
        notes.push("The PR head differs from local HEAD. Checks and reviews below describe the remote revision.".to_owned());
    }
    if checks.iter().any(|c| c.state == "failed") {
        notes.push("Open a failed check to inspect its logs.".into());
    }
    match inline {
        Some(rows) => {
            if rows.len() == 100 {
                notes.push("Showing the latest 100 inline review comments.".into());
            }
            comments.extend(rows.iter().filter_map(|c| parse_comment(c, "inline")));
        }
        None => notes.push("Inline review comments could not be loaded.".into()),
    }
    let pr = PullRequest {
        number,
        title: string(&v, "title"),
        url,
        state: string(&v, "state"),
        draft: v["isDraft"].as_bool().unwrap_or(false),
        head_sha: sha,
        head_branch: branch.clone(),
        stale,
        review_decision: string(&v, "reviewDecision"),
        checks,
        comments,
    };
    Ok(Evidence {
        branch,
        commit,
        status: "ready".into(),
        message: notes.join(" "),
        pr: Some(pr),
    })
}

impl Daemon {
    pub(crate) fn task_git_evidence(
        &self,
        project: &str,
        task_id: Option<&str>,
    ) -> Result<Response> {
        ensure!(
            Path::new(project).is_absolute(),
            "Select a local project checkout."
        );
        let root = Path::new(project)
            .canonicalize()
            .context("The local project checkout is unavailable.")?;
        let mut path = root.clone();
        let mut branch = String::new();
        if let Some(id) = task_id {
            let task = self
                .read_lock()
                .task(id)?
                .context("Task no longer exists.")?;
            let key = room_id(root.to_str().context("Project path is not UTF-8.")?);
            ensure!(
                key == task.room,
                "This task belongs to another project room."
            );
            if !task.worktree.is_empty() {
                ensure!(
                    task.worktree_device.is_empty() || task.worktree_device == self.device_name(),
                    "The task checkout is on another device."
                );
                let candidate = PathBuf::from(&task.worktree);
                ensure!(candidate.is_absolute(), "Task checkout is unavailable.");
                path = candidate
                    .canonicalize()
                    .context("The task checkout is unavailable.")?;
                ensure!(
                    room_id(path.to_str().context("Invalid task checkout path.")?) == key,
                    "The task checkout's repository has changed."
                );
            }
            branch = task.branch;
        }
        Ok(Response::TaskGitEvidence {
            evidence: inspect(&path, &branch)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn identifies_the_source_and_head_branch_of_cross_repo_prs() {
        let pr = json!({"headRepositoryOwner":{"login":"fork-owner"},"headRepository":{"name":"repo"},"headRefName":"fix"});
        assert!(matches_head(&pr, "Fork-Owner/Repo", "fix"));
        assert!(!matches_head(&pr, "base/repo", "fix"));
        assert!(!matches_head(&pr, "fork-owner/repo", "Fix"));
        assert_eq!(
            pr_base("https://github.com/base/repo/pull/3", 3).as_deref(),
            Some("base/repo")
        );
        assert!(pr_base("https://example.com/base/repo/pull/3", 3).is_none());
    }
    #[test]
    fn checks_and_review_evidence_keep_their_origin() {
        let failed = parse_check(
            &json!({"name":"lint","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://example.org/log"}),
        );
        assert_eq!(failed.state, "failed");
        assert!(!failed.url.is_empty());
        let pending = parse_check(
            &json!({"context":"ci","state":"PENDING","targetUrl":"javascript:alert(1)"}),
        );
        assert_eq!(pending.state, "pending");
        assert!(pending.url.is_empty());
        let inline=parse_comment(&json!({"id":12,"body":"Please update this","path":"README.md","line":null,"original_line":9,"user":{"login":"reviewer"}}),"inline").unwrap();
        assert!(inline.outdated);
        assert_eq!(inline.line, Some(9));
        assert_eq!(inline.id, "inline:12");
    }
}

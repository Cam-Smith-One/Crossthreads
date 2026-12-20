//! Local checkout selection for the desktop project picker.
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{bail, ensure, Context, Result};
use url::Url;

use crate::{Daemon, Response};

pub(crate) fn checkout_root(folder: &Path) -> Result<PathBuf> {
    ensure!(
        folder.is_absolute() && folder.is_dir(),
        "Choose an existing local Git checkout folder."
    );
    let folder = fs::canonicalize(folder)?;
    ensure!(
        folder.ancestors().any(|dir| dir.join(".git").exists()),
        "This folder is outside a Git checkout. Choose an existing checkout or clone a repository."
    );
    let output = Command::new("git")
        .arg("-C")
        .arg(&folder)
        .args(["rev-parse", "--show-toplevel"])
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .stdin(Stdio::null())
        .output()
        .context("Git is required to connect this project.")?;
    ensure!(
        output.status.success(),
        "This folder is outside a Git working tree."
    );
    let root = std::str::from_utf8(&output.stdout)?.trim_end_matches(['\n', '\r']);
    Ok(fs::canonicalize(root)?)
}

impl Daemon {
    pub(crate) fn crew_folder_selection(
        &self,
        room: &str,
        project: &str,
        bind: bool,
    ) -> Result<Response> {
        let root = checkout_root(Path::new(project))?;
        let path = root.to_str().context("Checkout path must be UTF-8.")?;
        let choosing_new = !bind && room.trim().is_empty();
        let room = crate::rooms::room_id(room);
        ensure!(
            choosing_new || crate::rooms::room_id(path) == room,
            "This checkout belongs to another project."
        );
        if bind {
            self.write_lock()
                .meta_set(&format!("crew_folder:{room}"), path)?;
        }
        Ok(Response::ProjectFolder {
            folder: Some(path.into()),
        })
    }

    pub(crate) fn bound_crew_folder(&self, room: &str) -> Option<PathBuf> {
        let path = self
            .read_lock()
            .meta_get(&format!("crew_folder:{room}"))
            .ok()??;
        let root = checkout_root(Path::new(&path)).ok()?;
        (root == Path::new(&path) && crate::rooms::room_id(root.to_str()?) == room).then_some(root)
    }

    pub(crate) fn git_checkouts(&self, known: &[String]) -> Result<Response> {
        let folders = self.recent_folder_paths()?;
        let mut seen = HashSet::new();
        let roots = known
            .iter()
            .take(20)
            .chain(folders.iter())
            .filter(|p| Path::new(p).is_absolute() && Path::new(p).is_dir())
            .filter_map(|folder| {
                checkout_root(Path::new(folder))
                    .ok()
                    .filter(|dir| seen.insert(dir.clone()))
                    .map(|dir| dir.to_string_lossy().into_owned())
            })
            .collect();
        Ok(Response::Folders { folders: roots })
    }
}

pub(crate) fn github_cli() -> &'static str {
    if cfg!(target_os = "macos") {
        ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
            .into_iter()
            .find(|file| Path::new(file).is_file())
            .unwrap_or("gh")
    } else {
        "gh"
    }
}

pub(crate) fn github_repositories(page: u32) -> Result<Response> {
    ensure!(page > 0, "Choose a valid repository page.");
    let out = Command::new(github_cli())
        .args([
            "api",
            "--hostname",
            "github.com",
            "--method",
            "GET",
            "user/repos",
            "-f",
            "sort=pushed",
            "-F",
            "per_page=100",
            "-F",
            &format!("page={page}"),
            "--jq",
            ".[].full_name",
        ])
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .output()
        .context("Install GitHub CLI to list repositories, or paste a Git URL.")?;
    ensure!(out.status.success(), "Could not list GitHub repositories. Check your connection and gh auth status, or paste a Git URL.");
    let names = std::str::from_utf8(&out.stdout)?
        .lines()
        .filter(|name| {
            let Some((owner, repo)) = name.split_once('/') else {
                return false;
            };
            valid_name(owner) && valid_name(repo)
        })
        .map(str::to_owned)
        .collect();
    Ok(Response::GitHubRepositories {
        repositories: names,
    })
}

pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.ends_with('.')
        && !name.eq_ignore_ascii_case(".git")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Parse only network Git transports. Git may otherwise interpret an input as
/// a local path or a command-backed transport helper.
fn remote(input: &str) -> Result<(String, String)> {
    let value = input.trim();
    ensure!(
        !value.is_empty() && value.len() <= 2048 && !value.chars().any(char::is_whitespace),
        "Enter an HTTPS or SSH repository URL."
    );
    let normalized = if let Some(scp) = value.strip_prefix("git@") {
        let (host, path) = scp
            .split_once(':')
            .context("Use git@host:owner/repository.git.")?;
        ensure!(
            !host.contains('/') && !host.contains('@'),
            "Invalid Git host."
        );
        format!("ssh://git@{host}/{path}")
    } else {
        value.to_owned()
    };
    let url = Url::parse(&normalized).context("Enter an HTTPS or SSH repository URL.")?;
    ensure!(
        matches!(url.scheme(), "https" | "ssh")
            && url.host_str().is_some()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && (url.username().is_empty() || (url.scheme() == "ssh" && url.username() == "git")),
        "Use an HTTPS or SSH repository URL without embedded credentials."
    );
    let tail = url
        .path()
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("");
    let name = tail.strip_suffix(".git").unwrap_or(tail);
    ensure!(
        valid_name(name),
        "The repository URL needs a valid checkout folder name."
    );
    // Preserve scp semantics for servers using home-relative repository paths.
    let transport = if value.starts_with("git@") {
        value.to_owned()
    } else {
        url.to_string()
    };
    Ok((transport, name.to_owned()))
}

pub(crate) fn clone_repository(input: &str, parent: &str) -> Result<Response> {
    let (remote, name) = remote(input)?;
    let requested = Path::new(parent);
    ensure!(requested.is_absolute(), "Choose an absolute parent folder.");
    let parent = requested
        .canonicalize()
        .context("The parent folder does not exist.")?;
    ensure!(parent.is_dir(), "Choose an existing parent folder.");
    let dest: PathBuf = parent.join(name);
    // Reserve the destination exclusively, including against another request for this clone.
    fs::create_dir(&dest).with_context(|| {
        format!(
            "Cannot create {}. Choose a parent where this checkout does not already exist.",
            dest.display()
        )
    })?;
    let mut git = Command::new("git");
    if remote.starts_with("https://github.com/") {
        // GitHub CLI auth may exist even when git has no global credential helper.
        // The helper command is fixed; it contains no user-provided text.
        git.arg("-c").arg(format!(
            "credential.https://github.com.helper=!{} auth git-credential",
            github_cli()
        ));
    }
    let cloned = git
        .args(["clone", "--no-recurse-submodules", "--"])
        .arg(&remote)
        .arg(&dest)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "https:ssh")
        .env(
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o ConnectTimeout=15",
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if !cloned.as_ref().is_ok_and(|status| status.success()) {
        // Only remove an empty reservation. Never delete other files from a user-selected folder.
        let _ = fs::remove_dir(&dest);
        if let Err(e) = cloned {
            return Err(e).context("Could not start Git. Install Git and retry.");
        }
        bail!("Git could not clone this repository. Check the URL and your Git credentials, then retry.");
    }
    Ok(Response::ProjectFolder {
        folder: Some(dest.to_string_lossy().into_owned()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crew_bindings_survive_restart_and_reject_reassigned_or_untracked_folders() {
        let scratch = tempfile::tempdir().unwrap();
        let checkout = scratch.path().join("checkout");
        let nested = checkout.join("src");
        std::fs::create_dir_all(&nested).unwrap();
        assert!(checkout_root(&nested).is_err());
        let git = |args: &[&str]| {
            assert!(Command::new("git")
                .arg("-C")
                .arg(&checkout)
                .args(args)
                .status()
                .unwrap()
                .success())
        };
        git(&["init", "--quiet"]);
        git(&[
            "remote",
            "add",
            "origin",
            "https://github.com/example/project.git",
        ]);
        let key = "github.com/example/project";
        let db = scratch.path().join("profile.db");
        let open = || {
            Daemon::new(
                ct_store::Store::open(&db).unwrap(),
                Box::new(ct_embed::HashEmbedder::default()),
            )
        };
        {
            let d = open();
            assert!(d
                .crew_folder_selection("", nested.to_str().unwrap(), false)
                .is_ok());
            assert!(d.bound_crew_folder(key).is_none());
            assert!(d
                .crew_folder_selection("github.com/example/other", nested.to_str().unwrap(), true)
                .is_err());
            d.crew_folder_selection(key, nested.to_str().unwrap(), true)
                .unwrap();
        }
        let d = open();
        assert_eq!(
            d.bound_crew_folder(key),
            Some(checkout.canonicalize().unwrap())
        );
        git(&[
            "remote",
            "set-url",
            "origin",
            "https://github.com/example/other.git",
        ]);
        assert!(d.bound_crew_folder(key).is_none());
    }

    #[test]
    fn remote_destinations_cannot_select_commands_or_parent_paths() {
        for input in [
            "file:///tmp/repo",
            "ext::helper",
            "https://u:secret@example.com/repo",
            "--upload-pack=command",
            "https://host/repo?token=abc",
            "https://host/%2e%2e",
            "git@host:../../..",
            "ssh://git@host/.git",
        ] {
            assert!(remote(input).is_err(), "{input}");
        }
        for input in [
            "git@example.com:team/demo.git",
            "https://example.com/team/demo.git",
            "ssh://git@example.com:2222/team/demo.git",
        ] {
            assert_eq!(remote(input).unwrap(), (input.into(), "demo".into()));
        }
    }

    #[test]
    fn existing_destination_is_never_reused() {
        let parent = tempfile::tempdir().unwrap();
        let checkout = parent.path().join("repo");
        fs::create_dir(&checkout).unwrap();
        fs::write(checkout.join("local.txt"), "keep").unwrap();
        assert!(
            clone_repository("https://example.com/repo", parent.path().to_str().unwrap()).is_err()
        );
        assert_eq!(
            fs::read_to_string(checkout.join("local.txt")).unwrap(),
            "keep"
        );
    }
}

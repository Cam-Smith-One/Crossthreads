#!/usr/bin/env python3
"""Check a commit-pinned Crossthreads task and publish only its approved draft PR."""
import argparse
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import shutil
import socket
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlsplit


class GateError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise GateError(message)


def command(argv, cwd, *, env=None, timeout=90, data=None):
    run = subprocess.run(argv, cwd=cwd, env=env, input=data, capture_output=True, timeout=timeout)
    if run.returncode:
        reason = run.stderr.decode(errors="replace").strip()[-1200:]
        raise GateError(f"{Path(argv[0]).name} failed ({run.returncode}). {reason}")
    return run.stdout


def git(cwd, *args):
    return command(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
                    "-C", str(cwd), *args], cwd).decode().rstrip("\n")


def rpc(payload):
    address = os.getenv("CROSSTHREADS_ADDR", "127.0.0.1:47100")
    host, port = address.rsplit(":", 1)
    host = host.strip("[]")
    if host == "localhost":
        host = "127.0.0.1"
    require(ipaddress.ip_address(host).is_loopback, "The approval daemon must be on loopback.")
    key = os.getenv("CROSSTHREADS_LOCAL_KEY")
    if not key:
        if sys.platform == "darwin":
            data = Path.home() / "Library/Application Support"
        elif os.name == "nt":
            data = Path(os.environ["LOCALAPPDATA"])
        else:
            data = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share")
        key = Path(os.environ.get("CROSSTHREADS_LOCAL_KEY_FILE", data / "crossthreads/local.key")).read_text().strip()
    with socket.create_connection((host, int(port)), timeout=15) as conn, conn.makefile("rwb") as stream:
        def send(request):
            stream.write(json.dumps(request).encode() + b"\n")
            stream.flush()
            line = stream.readline(4 * 1024 * 1024)
            require(line.endswith(b"\n"), "Incomplete or oversized daemon response.")
            return json.loads(line)
        require(send({"op": "hello", "key": key}).get("ok"), "Could not authenticate with the local approval daemon.")
        response = send(payload)
        require(response.get("type") == "task_changes", "The daemon could not resolve task evidence.")
        return response


def github_slug(url):
    match = re.fullmatch(r"(?:https://github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?", url, re.I)
    require(match, "Origin must name an explicit GitHub repository without embedded credentials.")
    return match[1].lower()


def inspect(args):
    evidence = rpc(dict(op="task_changes", room=args.room, id=args.task, project=str(args.project)))
    task = evidence.get("task") or {}
    branch = "ct/" + args.task
    require(task.get("id") == args.task and task.get("room") == args.room and evidence.get("room") == args.room,
            "The task and room do not match the release request.")
    require(Path(evidence.get("project") or "/").resolve() == args.project, "The daemon resolved another project.")
    require(evidence.get("worktree") and evidence.get("branch") == branch and evidence.get("dirty") is False and evidence.get("head") == args.head,
            "The task needs a clean worktree on its exact approved branch and commit.")
    base = evidence.get("base") or ""
    require(re.fullmatch(r"[a-f0-9]{40}", base) and base != args.head, "The reviewed change requires a distinct baseline.")
    reviews = [r for r in evidence.get("reviews", []) if r.get("head") == args.head and r.get("base") == base]
    require(reviews and reviews[0].get("id") == args.review_id and reviews[0].get("reviewer") == args.reviewer
            and reviews[0].get("state") == "approved" and reviews[0].get("assignee") == task.get("owner")
            and task.get("owner") and task["owner"] != args.reviewer,
            "A current independent approval for this task, baseline and exact commit is required.")
    require((reviews[0].get("response") or "").splitlines()[:1] == [f"APPROVE {args.review_id} {args.head} {args.task}"],
            "The recorded approval line does not match the release request.")
    tree = Path(evidence["worktree"]).resolve(strict=True)
    require(tree != args.project and Path(git(tree, "rev-parse", "--show-toplevel")).resolve() == tree
            and Path(git(tree, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
            == Path(git(args.project, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve(),
            "The task worktree must belong to the selected project.")
    require(git(tree, "symbolic-ref", "--short", "HEAD") == branch and git(tree, "rev-parse", "HEAD") == args.head
            and not git(tree, "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"),
            "The task checkout changed.")
    git(tree, "merge-base", "--is-ancestor", base, args.head)
    for flags in ([], ["--push"]):
        urls = git(tree, "remote", "get-url", "--all", *flags, "origin").splitlines()
        require(len(urls) == 1 and github_slug(urls[0]) == args.repo.lower(), "Origin does not match the explicitly selected GitHub repository.")
    git(tree, "check-ref-format", "refs/heads/" + args.base)
    return tree, base


def git_blob(tree, head, name):
    return command(["git", "cat-file", "blob", f"{head}:{name}"], tree)


def docs_checks(tree, base, head, paths):
    entries = set(git(tree, "ls-tree", "-rz", "--name-only", head).strip("\0").split("\0"))
    for name in paths:
        if name not in entries:
            continue
        mode = git(tree, "ls-tree", head, "--", name).split()[0]
        require(mode == "100644", f"Expected a regular documentation file: {name}")
        text = git_blob(tree, head, name).decode("utf-8")
        require("\0" not in text, f"Unexpected binary document: {name}")
        if not name.lower().endswith(".md"):
            continue
        patch = git(tree, "diff", "--no-ext-diff", "--no-textconv", "--unified=0", base, head, "--", name)
        added = set()
        for match in re.finditer(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", patch, re.M):
            start = int(match[1])
            added.update(range(start, start + int(match[2] or 1)))
        fence = ""
        for n, line in enumerate(text.splitlines(), 1):
            marker = re.match(r"^\s{0,3}(`{3,}|~{3,})", line)
            if marker:
                if not fence:
                    fence = marker[1]
                elif marker[1][0] == fence[0] and len(marker[1]) >= len(fence):
                    fence = ""
                continue
            if fence or n not in added:
                continue
            visible = re.sub(r"(`+).*?\1", "", line)
            for m in re.finditer(r"\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))", visible):
                target = urlsplit(m[1] or m[2])
                if target.scheme or target.netloc or not target.path:
                    continue
                path = unquote(target.path)
                path = posixpath.normpath(path.lstrip("/") if path.startswith("/") else posixpath.join(posixpath.dirname(name), path))
                require(path == "." or path in entries or any(p.startswith(path + "/") for p in entries),
                        f"{name}:{n}: missing repository-relative link {path}")
    return ["Changed documentation is UTF-8 text", "Added inline Markdown links resolve to tracked repository paths"]


def code_checks(tree, base, head):
    # The entry point is selected from the reviewed baseline and may not change in the task.
    entry = "scripts/check.sh"
    require(git(tree, "ls-tree", base, "--", entry).startswith(("100644 ", "100755 ")) and
            git(tree, "ls-tree", base, "--", entry) == git(tree, "ls-tree", head, "--", entry),
            "Code publication requires an unchanged project check script at scripts/check.sh.")
    require(sys.platform == "darwin" or sys.platform.startswith("linux"), "The code check runner requires macOS or Linux.")
    codex = shutil.which("codex")
    require(codex, "Install Codex CLI for OS-sandboxed project checks.")
    home = Path.home()
    with tempfile.TemporaryDirectory(prefix="ct-check-") as tmp:
        temp = Path(tmp).resolve()
        runtime, codex_home = temp / "runtime", temp / "codex"
        runtime.mkdir()
        codex_home.mkdir()
        # Start Codex outside the checkout so project config cannot replace this permission profile.
        roots = {":minimal": "read", str(temp): "read", str(tree): "write", str(runtime): "write", str(tree / ".git"): "deny"}
        tool_dirs = [Path(p).resolve() for p in os.get_exec_path() if Path(p).is_absolute()]
        tool_dirs = [p for p in tool_dirs if p != home and p != tree and tree not in p.parents and p != Path("/")]
        runtimes = [home / ".rustup", home / ".cargo/registry", home / ".cargo/git", home / ".npm/_cacache"]
        npm = shutil.which("npm")
        if npm:
            runtimes.extend(p for p in Path(npm).resolve().parents if p.name == "npm" and (p / "package.json").is_file())
        sdk = None
        if sys.platform == "darwin":
            developer = Path("/Library/Developer/CommandLineTools")
            sdk = developer / "SDKs/MacOSX.sdk"
            if not sdk.is_dir() and Path("/usr/bin/xcode-select").exists():
                developer = Path(command(["/usr/bin/xcode-select", "--print-path"], temp).decode().strip())
                sdk = developer / "Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
            runtimes.extend([developer, Path("/System/Library/OpenSSL")])
            clang_bin = developer / "usr/bin"
            if not (clang_bin / "clang").exists():
                clang_bin = developer / "Toolchains/XcodeDefault.xctoolchain/usr/bin"
            if (clang_bin / "clang").exists():
                tool_dirs.insert(0, clang_bin)
        for path in [*tool_dirs, *runtimes]:
            if path.exists():
                roots[str(path)] = "read"
        config = "[permissions.release_check.filesystem]\n" + "".join(f"{json.dumps(k)} = {json.dumps(v)}\n" for k,v in roots.items())
        (codex_home / "config.toml").write_text(config)
        cargo_home = runtime / "cargo"
        cargo_home.mkdir()
        for name in ("registry", "git"):
            if (home / ".cargo" / name).is_dir():
                (cargo_home / name).symlink_to(home / ".cargo" / name, target_is_directory=True)
        npm_cache = runtime / "npm"
        npm_cache.mkdir()
        if (home / ".npm/_cacache").is_dir():
            (npm_cache / "_cacache").symlink_to(home / ".npm/_cacache", target_is_directory=True)
        env = {"HOME": str(runtime), "CODEX_HOME": str(codex_home), "TMPDIR": str(runtime),
               "PATH": os.pathsep.join(map(str, tool_dirs)), "CARGO_HOME": str(cargo_home),
               "CARGO_NET_OFFLINE": "true", "RUSTUP_HOME": str(home / ".rustup"),
               "npm_config_cache": str(npm_cache), "npm_config_offline": "true", "CI": "1"}
        if sdk and sdk.is_dir():
            env["SDKROOT"] = str(sdk.resolve())
        cmd = [codex, "sandbox", "-P", "release_check", "-C", str(temp), "--", "/bin/bash", "-c",
               'cd -- "$1" && exec /bin/bash scripts/check.sh', "ct-release-check", str(tree)]
        # The launcher passes no auth environment or user-supplied command.
        run = subprocess.run(cmd, cwd=temp, env=env, stdin=subprocess.DEVNULL, stdout=sys.stderr,
                             stderr=sys.stderr, timeout=1800)
        require(run.returncode == 0, "Sandboxed project checks failed. Confirm the toolchain and offline dependencies are available.")
    return ["Base-pinned scripts/check.sh passed inside Codex OS sandbox"]


def checks(tree, base, head):
    git(tree, "diff", "--check", "--no-ext-diff", "--no-textconv", base, head)
    paths = git(tree, "diff", "--name-only", "--no-renames", "-z", base, head).rstrip("\0").split("\0")
    require(paths != [""], "The approved range contains no changed files.")
    docs = all(PurePosixPath(p).suffix.lower() in {".md", ".rst"} and
               ("/" not in p or p.startswith("docs/")) for p in paths)
    return ["git diff --check"] + (docs_checks(tree, base, head, paths) if docs else code_checks(tree, base, head))


def remote_refs(tree, endpoint, refs):
    return {ref: sha for sha,ref in (line.split("\t", 1) for line in
            git(tree, "ls-remote", "--refs", endpoint, *refs).splitlines())}


def gh(tree, route, *args, data=None):
    env = dict(os.environ, GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1")
    return json.loads(command(["gh", "api", "--hostname", "github.com", route, *args],
                              tree, env=env, data=data))


def exact_pr(pr, args, branch, base):
    return (pr.get("state") == "open" and pr.get("draft") is True
            and pr["base"]["repo"]["full_name"].lower() == args.repo.lower()
            and pr["base"]["ref"] == args.base and pr["base"]["sha"] == base
            and pr["head"]["repo"]["full_name"].lower() == args.repo.lower()
            and pr["head"]["ref"] == branch and pr["head"]["sha"] == args.head)


def find_pr(tree, args, branch, base):
    rows = gh(tree, f"repos/{args.repo}/pulls", "--method", "GET", "-f", "state=all",
              "-f", f"head={args.repo.split('/')[0]}:{branch}", "-f", "per_page=100")
    # Forked repositories may have a branch of the same name.
    rows = [r for r in rows if ((r.get("head") or {}).get("repo") or {}).get("full_name", "").lower() == args.repo.lower()]
    if not rows:
        return None
    require(len(rows) == 1 and exact_pr(rows[0], args, branch, base),
            "An existing pull request for this task is closed, ready for review, or points to different evidence.")
    return rows[0]


def publish(args):
    tree, base = inspect(args)
    passed = checks(tree, base, args.head)
    require(inspect(args) == (tree, base), "Task checkout or approval changed during checks.")
    branch = "ct/" + args.task
    result = dict(head=args.head, branch=branch, base=base, reviewer=args.reviewer,
                  review_id=args.review_id, checks=passed, repo=args.repo)
    if args.check_only:
        return dict(result, status="checked")
    body = args.body_file.read_text()
    require(0 < len(body.encode()) <= 64000, "Supply a PR body of up to 64,000 bytes.")
    target, source = "refs/heads/" + args.base, "refs/heads/" + branch
    endpoint = git(tree, "remote", "get-url", "--push", "origin")
    require(github_slug(endpoint) == args.repo.lower()
            and github_slug(git(tree, "ls-remote", "--get-url", endpoint)) == args.repo.lower(),
            "The Git transport destination changed.")
    refs = remote_refs(tree, endpoint, [target, source])
    require(refs.get(target) == base, "The destination base branch must point at the exact reviewed baseline.")
    require(refs.get(source) in (None, args.head), "A remote task branch already exists at another commit.")
    existing = find_pr(tree, args, branch, base)
    if not existing:
        require(inspect(args) == (tree, base), "Task checkout or approval changed before publishing.")
        if source not in refs:
            # An empty expected value is create-only: even a concurrent fast-forward cannot overwrite an existing branch.
            git(tree, "push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
                "--force-with-lease=" + source + ":", endpoint, args.head + ":" + source)
        require(remote_refs(tree, endpoint, [target,source]) == {target:base,source:args.head},
                "Remote refs moved before opening the draft.")
        try:
            gh(tree, f"repos/{args.repo}/pulls", "--method", "POST", "--input", "-",
               data=json.dumps(dict(title=args.title, body=body, head=branch, base=args.base,
                                    draft=True, maintainer_can_modify=False)).encode())
        except GateError:
            # The server can create the PR even if its reply is lost.
            existing = find_pr(tree, args, branch, base)
            if not existing:
                raise
        if not existing:
            existing = find_pr(tree, args, branch, base)
    require(existing and exact_pr(existing,args,branch,base), "GitHub has not confirmed the exact draft. Retry the same release request.")
    return dict(result, status="draft", url=existing["html_url"], number=existing["number"])


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog="Markdown and reStructuredText changes in the top level or docs/ use documentation checks. Other changes require the base revision's unchanged scripts/check.sh, installed Codex CLI and locally available dependencies.")
    for field in ("project", "room", "task", "head", "reviewer", "review-id", "repo", "base", "title", "body-file"):
        parser.add_argument("--" + field, required=True, type=Path if field in ("project","body-file") else str)
    parser.add_argument("--check-only", action="store_true", help="verify local evidence and checks without contacting GitHub")
    args = parser.parse_args()
    try:
        args.project = args.project.resolve(strict=True)
        require(re.fullmatch(r"[0-9a-f]{40}",args.head) and re.fullmatch(r"tk_[0-9a-f]{1,29}",args.task)
                and re.fullmatch(r"rv_[0-9a-f]{24}", args.review_id), "Invalid task, review ID or full commit SHA.")
        require(re.fullmatch(r"[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+",args.repo) and args.base != "ct/"+args.task
                and args.base and not args.base.startswith("-"), "Invalid destination repository or base branch.")
        require(args.title.strip() and len(args.title) <= 256, "Supply a PR title of 1–256 characters.")
        print(json.dumps(publish(args)))
    except (GateError,OSError,ValueError,KeyError,subprocess.SubprocessError) as exc:
        print(json.dumps({"status":"blocked","error":str(exc)}))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

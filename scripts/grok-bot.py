#!/usr/bin/env python3
"""Set up the local Crossthreads relay for a Grok Bot webhook routine."""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import warnings
from urllib.parse import urlsplit

RELAY = Path(__file__).resolve().parents[1] / "services" / "grokbot-relay"


def default_dir():
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/Crossthreads Grok Bot Relay"
    return Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / ".config") / "crossthreads/grok-bot-relay"


def private_dir(directory, create=False):
    if os.name != "posix":
        raise ValueError("The setup helper requires macOS or Linux for private file permissions. The local self-test works on Windows with Node 24+.")
    if not directory.is_absolute():
        raise ValueError("Choose an absolute state directory.")
    if create:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("The state directory must be an owner-only directory (mode 0700).")


def read_config(directory):
    private_dir(directory)
    fd = os.open(directory / "relay.json", os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd) as f:
        info = os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("The configuration file must belong to you and have mode 0600.")
        try:
            value = json.load(f)
        except ValueError:
            raise ValueError("Invalid relay configuration JSON.") from None
    return validate(value)


def https(value, origin=False):
    value = value.strip()
    try:
        parts = urlsplit(value)
        _ = parts.port
        valid = parts.scheme == "https" and parts.hostname and not parts.username and not parts.password
        valid = valid and not parts.fragment and not any(c.isspace() or ord(c) < 32 for c in value)
        if origin:
            valid = valid and not parts.query and parts.path in ("", "/")
    except ValueError:
        valid = False
    if not valid:
        raise ValueError("Use an HTTPS origin with no path or credentials." if origin else "Enter the complete HTTPS routine webhook URL copied from Grok Bot.")
    return value.rstrip("/") if origin else value


def validate(cfg):
    required = {"origin", "bot", "webhook", "key", "desktop", "port"}
    if not isinstance(cfg, dict) or set(cfg) != required:
        raise ValueError("Invalid relay configuration fields.")
    if not all(isinstance(cfg[k], str) for k in required - {"port"}):
        raise ValueError("Invalid relay configuration values.")
    https(cfg["origin"], True)
    https(cfg["webhook"])
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", cfg["bot"]):
        raise ValueError("Choose a bot alias of 1–64 letters, digits, hyphens or underscores.")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43,256}", cfg["desktop"]):
        raise ValueError("Invalid generated desktop bearer.")
    if cfg["key"] == cfg["desktop"] or not re.fullmatch(r"[!-~]{1,4096}", cfg["key"]):
        raise ValueError("Enter the routine's webhook key or full Bearer header.")
    if type(cfg["port"]) is not int or not 1 <= cfg["port"] <= 65535:
        raise ValueError("Choose a loopback port between 1 and 65535.")
    return cfg


def save_config(directory, cfg, replace):
    validate(cfg)
    private_dir(directory, True)
    target = directory / "relay.json"
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as f:
        temp = Path(f.name)
        try:
            json.dump(cfg, f, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
            if replace:
                os.replace(temp, target)
            else:
                os.link(temp, target)  # Atomically refuse an existing first-time configuration.
        finally:
            temp.unlink(missing_ok=True)


def node_environment():
    # Neither launch mode inherits relay credentials or Node injection/proxy settings.
    keep = ("PATH", "HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot", "LOCALAPPDATA")
    return {name: os.environ[name] for name in keep if name in os.environ}


def node():
    binary = shutil.which("node")
    if not binary:
        raise ValueError("Install Node.js 24 or newer first.")
    version = subprocess.check_output([binary, "--version"], text=True, env=node_environment()).strip()
    if not re.match(r"v[0-9]+\.", version) or int(version[1:].split(".")[0]) < 24:
        raise ValueError("Install Node.js 24 or newer first.")
    return binary


def setup(directory, replace):
    node()
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        raise ValueError("Run setup in an interactive terminal so secret input can be hidden.")
    target = directory / "relay.json"
    prior = None
    if target.exists() or target.is_symlink():
        if not replace:
            raise ValueError("A private configuration already exists. Use setup --replace to change it and retain your desktop bearer.")
        prior = read_config(directory)
    print("Open your Bot’s webhook-triggered routine and locate Webhook. You will need its POST URL and key.")
    print("Your Bot must be able to reach an HTTPS callback origin you operate. Configure your TLS proxy to forward to the local port.")
    origin = https(input("Callback HTTPS origin: "), True)
    bot = input("Bot alias [reviewer]: ").strip() or "reviewer"
    port_text = input("Local relay port [8787]: ").strip() or "8787"
    if not port_text.isascii() or not port_text.isdigit():
        raise ValueError("Choose a numeric port.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            webhook = https(getpass.getpass("Routine POST URL (hidden): "))
            key = getpass.getpass("Webhook key or Authorization header (hidden): ").strip()
        except getpass.GetPassWarning:
            raise ValueError("This terminal cannot hide input. Open an interactive local terminal.") from None
    key = re.sub(r"^(?:Authorization:\s*)?Bearer\s+", "", key, flags=re.IGNORECASE)
    cfg = validate(dict(origin=origin, bot=bot, port=int(port_text), webhook=webhook, key=key,
                        desktop=prior["desktop"] if prior else secrets.token_urlsafe(32)))
    if input(f"Save private relay configuration to {target}? [y/N] ").strip().lower() not in ("y", "yes"):
        print("Setup cancelled.")
        return
    save_config(directory, cfg, replace)
    print(f"Saved {target}. Configure the routine with the instruction below.")
    print(instruction(origin))
    print("Run this helper with start in one terminal, then connect in a second terminal.")


def instruction(origin):
    return (f"Read task.title and task.brief. Complete the task with your usual permissions. "
            f"Only accept callback URLs at the exact origin {origin} and path /v1/results/<task.id>. "
            'POST {"answer":"your result"} to that URL with Content-Type: application/json and '
            'Authorization: Bearer <callback.bearer>. Keep that bearer out of your answer and logs.')


def run(args):
    directory = args.state_dir or default_dir()
    if args.action == "self-test":
        print("Running the production relay against a local simulated routine. All HTTP traffic uses loopback. No account or saved configuration is used.", flush=True)
        subprocess.run([node(), "--test", "--test-name-pattern=^one delivery", "server.test.mjs"],
                       cwd=RELAY, env=node_environment(), check=True)
        return
    if args.action == "setup":
        setup(directory, args.replace)
        return
    cfg = read_config(directory)
    local = f"http://127.0.0.1:{cfg['port']}"
    if args.action == "start":
        env = node_environment()
        env.update(HOST="127.0.0.1", PORT=str(cfg["port"]), RELAY_PUBLIC_ORIGIN=cfg["origin"],
                   RELAY_DESKTOP_KEY=cfg["desktop"], RELAY_DB=str(directory / "tasks.sqlite"),
                   RELAY_BOTS_JSON=json.dumps({cfg["bot"]: {"url": cfg["webhook"], "key": cfg["key"]}}))
        print(f"Starting the local relay on {local}. Keep this terminal open. Ctrl+C stops it.", flush=True)
        os.umask(0o077)
        binary = node()
        os.execve(binary, [binary, str(RELAY / "server.mjs")], env)
    if args.action == "connect":
        print(f'Open a project room → Grok Bot. Set Relay URL to {local} and Bot to {cfg["bot"]}.')
        if not sys.stdin.isatty() or input("Copy the desktop bearer to the system clipboard now? [y/N] ").strip().lower() not in ("y", "yes"):
            return
        if sys.platform == "darwin":
            command = ["/usr/bin/pbcopy"]
        elif shutil.which("wl-copy"):
            command = ["wl-copy"]
        elif shutil.which("xclip"):
            command = ["xclip", "-selection", "clipboard"]
        else:
            raise ValueError("Clipboard unavailable. On Linux install wl-copy or xclip, or copy the desktop field from your private relay.json in a local editor.")
        subprocess.run(command, input=cfg["desktop"].encode(), check=True)
        print("Paste into Desktop bearer and save. Clear or replace the clipboard when finished.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", type=Path, help="absolute private state directory")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("self-test", help="run an account-free loopback task and callback")
    actions.add_parser("setup", help="configure a live routine privately").add_argument("--replace", action="store_true")
    actions.add_parser("start", help="run the configured relay on loopback in this terminal")
    actions.add_parser("connect", help="show room settings and optionally copy your desktop bearer")
    try:
        run(parser.parse_args())
    except KeyboardInterrupt:
        print("\nCancelled.", file=sys.stderr)
        return 130
    except (OSError, ValueError, subprocess.CalledProcessError, EOFError) as exc:
        print(f"Setup helper: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

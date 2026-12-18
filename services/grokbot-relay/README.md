# Grok Bot routine relay

This standalone Node.js service sends a Crossthreads task to a named Grok Bot routine and receives its answer. It needs Node 24 or newer and a persistent local volume for SQLite. The desktop makes outbound requests to the relay. The Bot's computer must be able to reach the relay's HTTPS callback endpoint.

## Guided local setup

Use **Python 3.8+** and **Node.js 24+** from the repository root. Try the production relay with a simulated routine first.

```sh
python3 scripts/grok-bot.py self-test
```

A passing test sends a synthetic task over loopback, posts its answer, restarts the relay and checks the stored result. The fixture uses a temporary database. It requires no account, credentials, running desktop, or internet access.

### Connect a live routine from macOS or Linux

1. Arrange an HTTPS callback origin that **the Bot’s computer can reach** through a reverse proxy you control. For a desktop on the relay machine, the proxy only needs to forward `POST /v1/results/<id>` to `http://127.0.0.1:8787`. The helper binds the relay to loopback. You manage the proxy, certificate and network access separately.
2. Ask your Grok Bot to create a webhook-triggered routine. Open **Webhook** in the routine and copy the **POST URL** and **key**. Leave the routine active and ensure its trigger accepts the project task payload. [Official Grok Bot routine triggers](https://docs.grok.com/grok-bot/routine-triggers)
3. Run `python3 scripts/grok-bot.py setup`. Enter the callback origin, a bot name, and the routine credentials. The terminal hides both the webhook URL and key. On confirmation it saves a private config and generates a separate desktop bearer. Paste the **routine instruction** printed at the end into the Bot routine. It includes your chosen callback origin.
4. Run `python3 scripts/grok-bot.py start` and keep that terminal open. In a second terminal run `python3 scripts/grok-bot.py connect`. It shows your room settings and asks before copying the desktop bearer to your clipboard. In **Project Desk → project room → Grok Bot**, enter the local relay URL, bot name and bearer, then save.
5. Create a small task such as “Reply with your Bot name,” and choose **Send task to bot**. The Bot receives that task’s title and brief. Its answer appears in the room and task. To let agents assign future tasks to it, enable **Let agents delegate** in that room.

The helper stores `relay.json` (mode `0600`) and the task database in an owner-only directory. On macOS it uses `~/Library/Application Support/Crossthreads Grok Bot Relay`. On Linux it uses `$XDG_CONFIG_HOME/crossthreads/grok-bot-relay` or `~/.config/crossthreads/grok-bot-relay`. To change a webhook or rotate the webhook key, stop the local relay, run `setup --replace`, and restart it. This retains the desktop bearer and task history. Linux clipboard support uses `wl-copy` or `xclip`.

If a real task stays pending, check the routine’s chat for the run, then verify the Bot can reach the exact callback origin in its instructions. A webhook acceptance confirms delivery. The task completes when the relay receives the authenticated answer.

## Manual deployment

1. Ask the Bot to create a webhook-triggered routine. Open the routine's **Webhook** section and copy its official POST URL and webhook key into the relay operator's secret store. Choose an alias such as `reviewer`. Keep the routine active and ensure its filters accept the relay's JSON payload. [Official Grok Bot routine trigger documentation](https://docs.grok.com/grok-bot/routine-triggers)
2. Set the routine instruction to read `task.title` and `task.brief`, perform the requested work, and submit the final answer from the Bot's computer. Pin the expected callback origin to your relay hostname in the routine instruction. For a matching origin, POST `{"answer":"..."}` to `callback.url` with `Content-Type: application/json` and `Authorization: Bearer <callback.bearer>`. Keep this task-scoped bearer out of transcripts, answers, logs and third-party requests. Respect normal Bot approvals.
3. Set the environment variables below, start the relay behind a TLS reverse proxy, and use its HTTPS origin, desktop key and chosen alias in Crossthreads. Treat the desktop bearer and each routine's webhook key as separate secrets. The routine receives only its task-scoped result bearer.

| Variable | Value |
| --- | --- |
| `RELAY_PUBLIC_ORIGIN` | HTTPS origin reachable by both desktop and Bot, e.g. `https://relay.example.com`. Local HTTP loopback is supported for tests. |
| `RELAY_DESKTOP_KEY` | Cryptographically random base64url secret, e.g. generate 32 bytes with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Store the generated value privately. |
| `RELAY_BOTS_JSON` | JSON map of aliases to operator-supplied routine credentials, e.g. `{"reviewer":{"url":"https://OFFICIAL-ROUTINE-URL","key":"ROUTINE-WEBHOOK-KEY"}}`. Use the exact URL/key copied from each routine. |
| `RELAY_DB` | SQLite file on persistent storage, default `data/tasks.sqlite`. Protect the database, its WAL files and backups as private task data. |
| `RELAY_TASK_TTL_SECONDS` | Callback lifetime, default 86400 seconds. Range 60–604800. |
| `HOST`, `PORT` | Default `127.0.0.1`, `8787`. |

Run `node server.mjs` from this directory. There are no npm dependencies or migrations to run by hand. Use a process supervisor and configure the TLS proxy to forward the three routes below, enforce request limits, and omit bodies and authorization headers from logs. The included Dockerfile runs as the unprivileged Node user. When using it, mount a writable persistent volume at `/data`, publish port 8787 only to your proxy, and inject the environment from your deployment secret manager.

## Desktop wire protocol

All endpoints accept or return JSON. Authenticate both desktop endpoints with `Authorization: Bearer <RELAY_DESKTOP_KEY>`.

| Request | Behavior |
| --- | --- |
| `POST /v1/tasks` with `{"id":"ct-123","bot":"reviewer","title":"Review draft","brief":"Summarize the attached paragraph."}` | A new task returns HTTP 202. An identical replay returns HTTP 200 and the current record. Reusing an ID with different bot/title/brief returns 409. The server chooses the destination from the bot alias. |
| `GET /v1/tasks/ct-123` | Returns `{"id":"ct-123","bot":"reviewer","status":"pending"}`, or 404 for an unknown ID. Poll with a few seconds between requests. Completed records include `"status":"complete","answer":"..."`. Failed records include `"status":"failed","error":"..."`. |
| `POST /v1/results/ct-123` with `{"answer":"..."}` | Requires the per-task result bearer in the Authorization header. Returns 200 on success. Repeating the exact answer is safe until expiry. A conflicting second answer returns 409 and an expired callback returns 410. |

Task IDs and aliases use ASCII letters, digits, hyphens and underscores. IDs allow 1–128 characters, aliases 1–64. Titles allow 512 Unicode characters and briefs allow 16,384. Answers allow 32 KiB of UTF-8. Input errors return `{"error":"..."}`. A new submission can return 202 with a failed task status, so always read the JSON.

## Delivery and recovery

The relay reserves each task ID durably before issuing a single HTTPS POST. It disables webhook redirects and bounds dispatch to ten seconds. HTTP 200 from the routine means it accepted the trigger; only a valid callback completes the task. Other HTTP responses mark the task failed. A network timeout or a process crash can leave delivery uncertain. The task stays pending for a possible callback until its deadline, then becomes expired. The relay never automatically resends an uncertain task. Inspect the Bot's run history before intentionally creating a fresh task ID. [Official webhook delivery semantics](https://docs.grok.com/grok-bot/routine-triggers)

The database retains the task fingerprint and ID across restarts, keeping old desktop replays from launching new runs. It stores the callback token's hash and the returned answer. Completed answers and failure details are cleared seven days after the callback deadline; their IDs then return expired. Back up SQLite consistently, including outstanding WAL writes. Give each independent deployment its own credentials and database. Rotation of the desktop or routine key takes effect on restart; already-issued task-specific callbacks retain their original lifetime.

Run `node --test server.test.mjs` for the local integration suite. The tests exercise inbound HTTP, SQLite restart recovery, concurrent duplicate submissions, callback authorization, expiry, upstream failure and immutable answers using an injected mock routine transport.

For a full transport test, run these commands from the repository root with Node 24+, Python 3 and OpenSSL available.

```sh
cargo build --locked -p ct-daemon
python3 services/grokbot-relay/daemon-e2e.py
```

This starts the actual Rust daemon and Node relay with isolated databases, generated credentials and a loopback HTTPS stand-in for the Grok routine. The harness submits a room task, repeats the assignment, restarts both processes, sends the routine's callback twice and polls the result twice. It checks the durable task result, the single webhook delivery and the single answer addressed to the human. The second case sends a lead handoff to the room’s named bot and collects the answer by its task ID. It also checks that earlier tasks, rooms without opt-in, and assignments after opt-out generate no webhook. A passing run prints the task and room message IDs; the harness then removes its temporary state. A production Grok Bot execution still requires a configured live routine.

import http from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const taskId = /^[A-Za-z0-9_-]{1,128}$/;
const botName = /^[A-Za-z0-9_-]{1,64}$/;
const digest = value => createHash("sha256").update(value).digest();
const day = 86_400_000;

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function check(ok, status, message) {
  if (!ok) throw new RequestError(status, message);
}

function publicOrigin(raw) {
  const u = new URL(raw);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
  if ((u.protocol !== "https:" && !(loopback && u.protocol === "http:")) ||
      u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw Error();
  return u.origin;
}

export function configFromEnv(env) {
  let origin, spec;
  try { origin = publicOrigin(env.RELAY_PUBLIC_ORIGIN); spec = JSON.parse(env.RELAY_BOTS_JSON); }
  catch { throw Error("Set RELAY_PUBLIC_ORIGIN and RELAY_BOTS_JSON as described in README.md."); }
  const desktopKey = env.RELAY_DESKTOP_KEY;
  if (!desktopKey || !/^[A-Za-z0-9_-]{43,256}$/.test(desktopKey))
    throw Error("Set RELAY_DESKTOP_KEY to a randomly generated base64url secret of at least 32 bytes.");
  if (!spec || typeof spec !== "object" || Array.isArray(spec) || !Object.keys(spec).length)
    throw Error("Configure at least one named routine in RELAY_BOTS_JSON.");
  const bots = new Map();
  for (const [name, settings] of Object.entries(spec)) {
    let url;
    try { url = new URL(settings.url); } catch { throw Error("Invalid routine webhook URL."); }
    if (!botName.test(name) || url.protocol !== "https:" || url.username || url.password || url.hash ||
        typeof settings.key !== "string" || !settings.key || /[\r\n]/.test(settings.key) || settings.key === desktopKey)
      throw Error("Invalid bot alias, HTTPS routine URL or webhook key.");
    bots.set(name, { url: url.href, key: settings.key });
  }
  const ttl = Number(env.RELAY_TASK_TTL_SECONDS ?? 86400);
  if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl > 604800) throw Error("Task TTL must be 60 through 604800 seconds.");
  return { origin, desktopKey, bots, ttlMs: ttl * 1000, database: resolve(env.RELAY_DB || "data/tasks.sqlite") };
}

function authorize(request, expected) {
  const match = /^Bearer ([^\s]{1,512})$/.exec(request.headers.authorization || "");
  check(match && timingSafeEqual(digest(match[1]), expected), 401, "Unauthorized");
}

async function body(request) {
  check(request.headers["content-type"]?.split(";")[0].trim().toLowerCase() === "application/json", 415, "Expected application/json");
  const chunks = [];
  let n = 0;
  for await (const chunk of request) {
    n += chunk.length;
    check(n <= 256 * 1024, 413, "Request body too large");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new RequestError(400, "Invalid JSON"); }
  check(data && typeof data === "object" && !Array.isArray(data), 400, "Expected JSON object");
  return data;
}

function status(row) {
  const result = { id: row.id, bot: row.bot, status: row.status };
  if (row.answer !== null) result.answer = row.answer;
  if (row.error) result.error = row.error;
  return result;
}

export function createRelay(config, { send = fetch, clock = Date.now } = {}) {
  const desktopHash = digest(config.desktopKey);
  mkdirSync(dirname(config.database), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(config.database);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS tasks(
      id TEXT PRIMARY KEY, bot TEXT NOT NULL, fingerprint TEXT NOT NULL, token_hash TEXT NOT NULL,
      expires INTEGER NOT NULL, status TEXT NOT NULL, answer TEXT, error TEXT
    );
    CREATE INDEX IF NOT EXISTS task_expiry ON tasks(status,expires);`);
  const read = db.prepare("SELECT * FROM tasks WHERE id=?");
  const insert = db.prepare("INSERT OR IGNORE INTO tasks(id,bot,fingerprint,token_hash,expires,status) VALUES (?,?,?,?,?,'pending')");
  const update = db.prepare("UPDATE tasks SET status=?,answer=?,error=? WHERE id=? AND status='pending'");
  const expire = db.prepare("UPDATE tasks SET status='expired',answer=NULL,error=NULL WHERE (status='pending' AND expires<=?) OR (status IN ('complete','failed') AND expires<=?)");
  function sweep() { const now = clock(); expire.run(now, now - 7 * day); }
  const timer = setInterval(sweep, 60_000);
  timer.unref();

  async function dispatch(task) {
    const { id, bot, title, brief } = task;
    check(Object.keys(task).every(k => ["id","bot","title","brief"].includes(k)) &&
      typeof id === "string" && taskId.test(id) && typeof bot === "string" && botName.test(bot) &&
      typeof title === "string" && title.trim() && [...title].length <= 512 &&
      typeof brief === "string" && [...brief].length <= 16_384, 400, "Invalid task fields");
    const fingerprint = digest(JSON.stringify([bot,title,brief])).toString("hex");
    function replay(row) {
      check(row.fingerprint === fingerprint, 409, "Task ID already has different content");
      return [200, status(row)];
    }
    const prior = read.get(id);
    if (prior) return replay(prior);
    const routine = config.bots.get(bot);
    check(routine, 404, "Unknown bot");
    const token = randomBytes(32).toString("base64url");
    const expires = clock() + config.ttlMs;
    if (!insert.run(id,bot,fingerprint,digest(token).toString("hex"),expires).changes) return replay(read.get(id));

    // Commit the idempotency reservation before the external side effect.
    // An interrupted delivery is never automatically repeated.
    const callback = { url: config.origin + "/v1/results/" + id, bearer: token, expires_at: new Date(expires).toISOString() };
    const payload = {
      task: { id, bot, title, brief }, callback,
      instruction: "Complete the assigned task. Using HTTP on your bot computer, POST JSON {answer: your final answer string} to callback.url with Content-Type application/json and Authorization: Bearer followed by callback.bearer. Keep the bearer out of the answer.",
    };
    try {
      const res = await send(routine.url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { authorization: "Bearer " + routine.key, "content-type": "application/json" },
        body: JSON.stringify(payload) });
      if (res.status !== 200)
        update.run("failed", null, "Routine did not accept the webhook (HTTP " + res.status + ").", id);
      await res.body?.cancel().catch(() => {});
    } catch {
      update.run("pending", null, "Delivery is unconfirmed. Waiting for the routine callback until expiry.", id);
    }
    sweep();
    return [202, status(read.get(id))];
  }

  async function result(request, id) {
    const row = read.get(id);
    // Use the same unauthorized response for a missing task and a bad token.
    authorize(request, row ? Buffer.from(row.token_hash, "hex") : Buffer.alloc(32));
    check(row && clock() < row.expires, 410, "Callback expired");
    const { answer } = await body(request);
    check(typeof answer === "string" && answer.trim() && Buffer.byteLength(answer) <= 32768, 400, "Invalid answer (limit 32768 bytes)");
    check(clock() < row.expires, 410, "Callback expired");
    update.run("complete", answer, null, id);
    const current = read.get(id);
    check(current.status === "complete" && current.answer === answer, 409, "Task already closed");
    return [200, { ok: true }];
  }

  const server = http.createServer(async (req, res) => {
    function reply(code, value) {
      res.writeHead(code, {"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
      res.end(JSON.stringify(value));
    }
    try {
      sweep();
      const route = /^\/v1\/(tasks|results)(?:\/([A-Za-z0-9_-]{1,128}))?$/.exec(req.url || "");
      check(route,404,"Unknown endpoint");
      const [,collection,id] = route;
      if (collection === "results") {
        check(id && req.method === "POST",404,"Unknown endpoint");
        const [code,data] = await result(req,id); reply(code,data);
      } else {
        authorize(req,desktopHash);
        if (req.method === "POST" && !id) {
          const [code,data] = await dispatch(await body(req)); reply(code,data);
        } else {
          check(req.method === "GET" && id,404,"Unknown endpoint");
          const row = read.get(id); check(row,404,"Unknown task"); reply(200,status(row));
        }
      }
    } catch (e) {
      reply(e instanceof RequestError ? e.status : 500, {error: e instanceof RequestError ? e.message : "Internal relay error"});
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  server.on("close", () => { clearInterval(timer); db.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  try {
    const server = createRelay(configFromEnv(process.env));
    server.on("error", () => { console.error("Relay listener failed."); process.exitCode = 1; server.close(); });
    server.listen(Number(process.env.PORT || 8787), process.env.HOST || "127.0.0.1", () => console.log("Grok Bot relay is listening."));
    for (const sig of ["SIGTERM","SIGINT"]) process.once(sig, () => server.close());
  } catch {
    console.error("Could not start relay. Check configuration, database permissions and Node version against README.md.");
    process.exitCode = 1;
  }
}

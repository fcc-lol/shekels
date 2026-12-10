import express from "express";
import Database from "better-sqlite3";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { buildXlsx } from "./xlsx.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const port = Number(process.env.PORT) || 3121;

const MAX_NAME_LENGTH = 40;
const MAX_COUNT = 999;
const MAX_OPS_PER_REQUEST = 500;
const HEARTBEAT_MS = 15000;
const ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

const db = new Database(process.env.DB_PATH || join(__dirname, "data.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("synchronous = FULL");

db.exec(`
  CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    removed_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS clients (
    id TEXT PRIMARY KEY,
    last_seq INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    client_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    person_id TEXT,
    detail TEXT
  );
`);

const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
const setMeta = db.prepare(
  "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
);

if (!getMeta.get("epoch")) setMeta.run("epoch", randomUUID());
if (!getMeta.get("version")) setMeta.run("version", "0");

const epoch = getMeta.get("epoch").value;
let version = Number(getMeta.get("version").value);

const selectPeople = db.prepare(
  "SELECT id, name, count FROM people WHERE removed_at IS NULL ORDER BY created_at, id",
);
const selectPerson = db.prepare("SELECT id, count, removed_at FROM people WHERE id = ?");
const selectByNameKey = db.prepare(
  "SELECT id FROM people WHERE name_key = ? AND removed_at IS NULL",
);
const insertPerson = db.prepare(
  "INSERT INTO people (id, name, name_key, count, created_at) VALUES (?, ?, ?, 0, ?)",
);
const updateCount = db.prepare("UPDATE people SET count = ? WHERE id = ?");
const markRemoved = db.prepare("UPDATE people SET removed_at = ? WHERE id = ?");
const selectClient = db.prepare("SELECT last_seq FROM clients WHERE id = ?");
const upsertClient = db.prepare(
  "INSERT INTO clients (id, last_seq) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET last_seq = excluded.last_seq",
);
const insertLog = db.prepare(
  "INSERT INTO log (at, client_id, seq, type, person_id, detail) VALUES (?, ?, ?, ?, ?, ?)",
);

const cleanName = (value) =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim()
    : "";
const nameKey = (name) => name.toLocaleLowerCase("en-US");

function lastSeqFor(clientId) {
  if (!clientId) return 0;
  const row = selectClient.get(clientId);
  return row ? row.last_seq : 0;
}

// Applies one operation. Returns true when it changed the shared state.
function applyOp(op, now) {
  switch (op.type) {
    case "add": {
      const name = cleanName(op.name);
      if (!name || !ID_PATTERN.test(op.personId ?? "")) return false;
      if (selectPerson.get(op.personId)) return false;
      // Two admins adding the same name at once end up with one row.
      if (selectByNameKey.get(nameKey(name))) return false;
      insertPerson.run(op.personId, name, nameKey(name), now);
      return true;
    }
    case "delta": {
      if (op.d !== 1 && op.d !== -1) return false;
      const person = selectPerson.get(op.personId ?? "");
      if (!person || person.removed_at !== null) return false;
      const next = Math.min(MAX_COUNT, Math.max(0, person.count + op.d));
      if (next === person.count) return false;
      updateCount.run(next, person.id);
      return true;
    }
    case "remove": {
      const person = selectPerson.get(op.personId ?? "");
      if (!person || person.removed_at !== null) return false;
      markRemoved.run(now, person.id);
      return true;
    }
    default:
      return false;
  }
}

// Each client numbers its operations. Anything at or below the last number we
// have stored was already applied, so a retried request can never count twice.
const applyOps = db.transaction((clientId, ops) => {
  const now = Date.now();
  let lastSeq = lastSeqFor(clientId);
  const startSeq = lastSeq;
  let changed = false;

  for (const op of ops) {
    if (op.seq <= lastSeq) continue;
    lastSeq = op.seq;
    const didChange = applyOp(op, now);
    if (didChange) changed = true;
    insertLog.run(
      now,
      clientId,
      op.seq,
      op.type,
      typeof op.personId === "string" ? op.personId.slice(0, 64) : null,
      op.type === "add" ? cleanName(op.name) : op.type === "delta" ? String(op.d) : didChange ? null : "no-op",
    );
  }

  if (lastSeq !== startSeq) upsertClient.run(clientId, lastSeq);
  if (changed) setMeta.run("version", String(version + 1));
  return changed;
});

function snapshot(clientId) {
  return {
    epoch,
    version,
    people: selectPeople.all(),
    ack: lastSeqFor(clientId),
  };
}

// ---------------------------------------------------------------------------
// Live updates (Server-Sent Events)
// ---------------------------------------------------------------------------

const subscribers = new Set();

function sendEvent(subscriber, event, data) {
  try {
    subscriber.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    subscribers.delete(subscriber);
  }
}

function broadcast() {
  for (const subscriber of subscribers) {
    sendEvent(subscriber, "state", snapshot(subscriber.clientId));
  }
}

setInterval(() => {
  for (const subscriber of subscribers) sendEvent(subscriber, "hb", {});
}, HEARTBEAT_MS).unref();

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));

const validClientId = (value) =>
  typeof value === "string" && ID_PATTERN.test(value) ? value : null;

app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

app.get("/api/state", (req, res) => {
  res.json(snapshot(validClientId(req.query.client)));
});

app.get("/api/events", (req, res) => {
  const subscriber = { res, clientId: validClientId(req.query.client) };

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 2000\n\n");
  sendEvent(subscriber, "state", snapshot(subscriber.clientId));

  subscribers.add(subscriber);
  req.on("close", () => subscribers.delete(subscriber));
});

// The list as an Excel file: one row per person, alphabetical, with a total.
app.get("/api/export.xlsx", (req, res) => {
  const people = selectPeople
    .all()
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  const total = people.reduce((sum, person) => sum + person.count, 0);
  const rows = [
    ["Name", "Drinks"],
    ...people.map((person) => [person.name, person.count]),
    ["Total", total],
  ];
  const file = buildXlsx("Shekels", rows, [0, rows.length - 1]);
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

  res.set({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="shekels-${date}.xlsx"`,
    "Content-Length": file.length,
  });
  res.end(file);
});

app.post("/api/ops", (req, res) => {
  const clientId = validClientId(req.body?.clientId);
  const ops = req.body?.ops;

  if (!clientId || !Array.isArray(ops) || ops.length > MAX_OPS_PER_REQUEST) {
    return res.status(400).json({ error: "Bad request" });
  }

  const valid = ops.every(
    (op) =>
      op !== null &&
      typeof op === "object" &&
      Number.isSafeInteger(op.seq) &&
      op.seq > 0 &&
      typeof op.type === "string",
  );
  if (!valid) return res.status(400).json({ error: "Bad operation" });

  const ordered = [...ops].sort((a, b) => a.seq - b.seq);

  try {
    const changed = applyOps(clientId, ordered);
    if (changed) version += 1;
    res.json(snapshot(clientId));
    if (changed) broadcast();
  } catch (error) {
    console.error("Failed to apply operations", error);
    res.status(500).json({ error: "Could not save" });
  }
});

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// Hashed build assets never change; the page itself must always be fresh.
app.use(
  "/assets",
  express.static(join(__dirname, "dist", "assets"), { immutable: true, maxAge: "1y" }),
);
app.use(express.static(join(__dirname, "dist"), { maxAge: 0 }));

app.get("*", (req, res) => {
  res.set("Cache-Control", "no-cache");
  res.sendFile(join(__dirname, "dist", "index.html"));
});

const server = app.listen(port, () => {
  console.log(`Server is running at http://localhost:${port}`);
});

function shutdown() {
  for (const subscriber of subscribers) subscriber.res.end();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

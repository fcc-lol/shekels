// Shared state for the drink list.
//
// Every tap becomes a numbered operation that is shown straight away, kept in
// a queue, and sent to the server until the server confirms it. The server
// remembers the highest number it has applied for this client, so a resend can
// never count a drink twice, and every state it sends says which operations it
// already includes ("ack"), so the screen never shows a tap twice either.

const STORAGE_KEY = 'shekels.client.v1';
const REQUEST_TIMEOUT_MS = 8000;
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000];
const STREAM_SILENCE_MS = 40000;
const POLL_FAST_MS = 4000;
const POLL_SLOW_MS = 20000;
const MAX_COUNT = 999;

export const MAX_NAME_LENGTH = 40;

export const cleanName = (value) =>
  value.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim();
export const nameKey = (name) => name.toLocaleLowerCase('en-US');

function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Identity and the unsent queue. Kept per tab so two tabs never share numbers.
// ---------------------------------------------------------------------------

function loadIdentity() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (
      saved &&
      typeof saved.clientId === 'string' &&
      Number.isSafeInteger(saved.seq) &&
      Array.isArray(saved.queue)
    ) {
      return saved;
    }
  } catch {
    // Storage unavailable or unreadable: start fresh in memory.
  }
  return { clientId: newId(), seq: 0, queue: [] };
}

let { clientId, seq, queue } = loadIdentity();

function persist() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ clientId, seq, queue }));
  } catch {
    // Nothing to do: the queue still lives in memory for this page.
  }
}
persist();

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let server = { epoch: null, version: -1, people: [] };
let loaded = false;
let streamOpen = false;
let sendFailing = false;
let snapshot = null;

const listeners = new Set();

function emit() {
  snapshot = null;
  for (const listener of listeners) listener();
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyQueue(people) {
  if (queue.length === 0) return people;

  const byId = new Map(people.map((person) => [person.id, { ...person }]));
  const takenNames = new Set(people.map((person) => nameKey(person.name)));

  for (const op of queue) {
    if (op.type === 'add') {
      if (byId.has(op.personId) || takenNames.has(nameKey(op.name))) continue;
      byId.set(op.personId, { id: op.personId, name: op.name, count: 0 });
      takenNames.add(nameKey(op.name));
    } else if (op.type === 'delta') {
      const person = byId.get(op.personId);
      if (person) person.count = Math.min(MAX_COUNT, Math.max(0, person.count + op.d));
    } else if (op.type === 'remove') {
      const person = byId.get(op.personId);
      if (person) {
        takenNames.delete(nameKey(person.name));
        byId.delete(op.personId);
      }
    }
  }
  return [...byId.values()];
}

export function getSnapshot() {
  if (!snapshot) {
    const people = applyQueue(server.people).sort(
      (a, b) =>
        a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1),
    );
    snapshot = {
      loaded,
      people,
      total: people.reduce((sum, person) => sum + person.count, 0),
      pending: queue.length,
      live: streamOpen,
      sendFailing,
    };
  }
  return snapshot;
}

function receive(state) {
  if (!state || !Array.isArray(state.people) || !Number.isSafeInteger(state.version)) return;

  const sameServer = state.epoch === server.epoch;
  if (sameServer && state.version < server.version) return;

  server = { epoch: state.epoch, version: state.version, people: state.people };
  loaded = true;

  const ack = Number.isSafeInteger(state.ack) ? state.ack : 0;
  const remaining = queue.filter((op) => op.seq > ack);
  if (remaining.length !== queue.length) {
    queue = remaining;
    persist();
  }
  emit();
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

let sending = false;
let retryTimer = null;
let failures = 0;

async function request(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function flush() {
  if (sending || queue.length === 0) return;
  sending = true;
  clearTimeout(retryTimer);

  try {
    while (queue.length > 0) {
      const state = await request('/api/ops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, ops: queue }),
      });
      failures = 0;
      if (sendFailing) {
        sendFailing = false;
        emit();
      }
      receive(state);
    }
  } catch {
    failures += 1;
    if (!sendFailing) {
      sendFailing = true;
      emit();
    }
    const delay = RETRY_DELAYS_MS[Math.min(failures - 1, RETRY_DELAYS_MS.length - 1)];
    retryTimer = setTimeout(flush, delay);
  } finally {
    sending = false;
  }
}

function enqueue(op) {
  seq += 1;
  queue = [...queue, { ...op, seq }];
  persist();
  emit();
  flush();
}

export function addPerson(rawName) {
  const name = cleanName(rawName);
  if (!name) return null;

  const existing = getSnapshot().people.find((person) => nameKey(person.name) === nameKey(name));
  if (existing) return existing.id;

  const personId = newId();
  enqueue({ type: 'add', personId, name });
  return personId;
}

export function changeCount(personId, d) {
  const person = getSnapshot().people.find((candidate) => candidate.id === personId);
  if (!person) return;
  if (d < 0 && person.count <= 0) return;
  if (d > 0 && person.count >= MAX_COUNT) return;
  enqueue({ type: 'delta', personId, d: d > 0 ? 1 : -1 });
}

export function removePerson(personId) {
  enqueue({ type: 'remove', personId });
}

// ---------------------------------------------------------------------------
// Receiving: a live stream, with polling as a safety net.
// ---------------------------------------------------------------------------

let source = null;
let silenceTimer = null;
let pollTimer = null;
let started = false;

async function refresh() {
  try {
    receive(await request(`/api/state?client=${encodeURIComponent(clientId)}`));
  } catch {
    // The next poll or the stream will catch up.
  }
}

function setStreamOpen(value) {
  if (streamOpen !== value) {
    streamOpen = value;
    emit();
    // Poll quickly while the stream is down, slowly while it is up.
    schedulePoll();
  }
}

function watchForSilence() {
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(() => {
    setStreamOpen(false);
    connect();
  }, STREAM_SILENCE_MS);
}

function connect() {
  if (typeof EventSource === 'undefined') return;
  if (source) source.close();

  source = new EventSource(`/api/events?client=${encodeURIComponent(clientId)}`);
  const current = source;
  watchForSilence();

  current.addEventListener('state', (event) => {
    if (current !== source) return;
    setStreamOpen(true);
    watchForSilence();
    try {
      receive(JSON.parse(event.data));
    } catch {
      // Ignore a malformed message; polling covers it.
    }
  });
  current.addEventListener('hb', () => {
    if (current !== source) return;
    setStreamOpen(true);
    watchForSilence();
  });
  current.onerror = () => {
    if (current !== source) return;
    setStreamOpen(false);
    // The browser retries by itself unless it gave up entirely.
    if (current.readyState === EventSource.CLOSED) {
      setTimeout(() => {
        if (current === source) connect();
      }, 2000);
    }
  };
}

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(
    async () => {
      if (document.visibilityState === 'visible') await refresh();
      schedulePoll();
    },
    streamOpen ? POLL_SLOW_MS : POLL_FAST_MS,
  );
}

function wake() {
  refresh();
  flush();
  if (!source || source.readyState !== EventSource.OPEN) connect();
  schedulePoll();
}

function sendOnExit() {
  if (queue.length === 0 || !navigator.sendBeacon) return;
  const body = new Blob([JSON.stringify({ clientId, ops: queue })], { type: 'application/json' });
  navigator.sendBeacon('/api/ops', body);
}

// A duplicated tab copies this tab's identity. The newer tab takes a new one,
// and leaves the copied queue to the tab that owns it.
function guardAgainstDuplicateTab() {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel('shekels');
  const nonce = newId();

  channel.onmessage = ({ data }) => {
    if (!data || data.clientId !== clientId) return;
    if (data.type === 'hello' && data.nonce !== nonce) {
      channel.postMessage({ type: 'taken', clientId, to: data.nonce });
    } else if (data.type === 'taken' && data.to === nonce) {
      clientId = newId();
      seq = 0;
      queue = [];
      persist();
      emit();
      connect();
      refresh();
    }
  };
  channel.postMessage({ type: 'hello', clientId, nonce });
}

export function start() {
  if (started) return;
  started = true;

  guardAgainstDuplicateTab();
  connect();
  refresh();
  flush();
  schedulePoll();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wake();
    else sendOnExit();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) wake();
  });
  window.addEventListener('pagehide', sendOnExit);
  window.addEventListener('online', wake);
}

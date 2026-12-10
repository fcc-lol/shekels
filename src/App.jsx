import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  MAX_NAME_LENGTH,
  addPerson,
  changeCount,
  cleanName,
  getSnapshot,
  nameKey,
  removePerson,
  start,
  subscribe,
} from './store.js';
import dreidelCoin from './assets/dreidel-coin.svg';
import coinStars from './assets/coin-stars.svg';

const SLOW_SAVE_MS = 1500;

function useSlowSave(pending) {
  const [slow, setSlow] = useState(false);
  const hasPending = pending > 0;

  useEffect(() => {
    if (!hasPending) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => clearTimeout(timer);
  }, [hasPending]);

  return slow;
}

function Status({ loaded, live, pending, sendFailing }) {
  const slow = useSlowSave(pending);
  const changes = `${pending} ${pending === 1 ? 'change' : 'changes'}`;

  let tone = 'ok';
  let text = 'Connected';

  if (pending > 0 && (sendFailing || slow)) {
    tone = 'bad';
    text = `Offline · ${changes} waiting to send`;
  } else if (!loaded) {
    tone = 'wait';
    text = 'Connecting…';
  } else if (!live) {
    tone = 'wait';
    text = 'Reconnecting…';
  }

  return (
    <p className={`status status-${tone}`} role="status">
      <span className="status-dot" aria-hidden="true" />
      {text}
    </p>
  );
}

function Row({ person, editing, flash, rowRef }) {
  const [confirming, setConfirming] = useState(false);

  // Counts how many times this row's number has changed while on screen, so
  // the coin pops on a change but not when the page loads or the row reappears.
  const [bump, setBump] = useState(0);
  const lastCount = useRef(person.count);

  useEffect(() => {
    if (!editing) setConfirming(false);
    setBump(0);
  }, [editing]);

  useEffect(() => {
    if (lastCount.current === person.count) return;
    lastCount.current = person.count;
    if (!editing) setBump((value) => value + 1);
  }, [person.count, editing]);

  const digits = String(person.count).length;

  return (
    <li ref={rowRef} className={`row${flash ? ' row-flash' : ''}`}>
      <span className="row-name">{person.name}</span>

      {editing ? (
        confirming ? (
          <span className="row-confirm">
            <button type="button" className="text-button" onClick={() => setConfirming(false)}>
              Keep
            </button>
            <button
              type="button"
              className="text-button text-button-danger"
              onClick={() => removePerson(person.id)}>
              Remove
            </button>
          </span>
        ) : (
          <span className="row-confirm">
            <span className="row-edit-count">{person.count}</span>
            <button
              type="button"
              className="text-button text-button-danger"
              onClick={() => setConfirming(true)}>
              Remove
            </button>
          </span>
        )
      ) : (
        <span className="row-controls">
          <button
            type="button"
            className="step step-minus"
            aria-label={`One fewer for ${person.name}`}
            disabled={person.count <= 0}
            onClick={() => changeCount(person.id, -1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12h14" />
            </svg>
          </button>

          <span
            key={bump}
            className={`coin${bump > 0 ? ' coin-bump' : ''}`}
            aria-label={`${person.count} drinks`}>
            <img className="coin-stars" src={coinStars} alt="" draggable="false" />
            <span className={`coin-number coin-digits-${digits}`}>
              {person.count}
            </span>
          </span>

          <button
            type="button"
            className="step step-plus"
            aria-label={`One more for ${person.name}`}
            onClick={() => changeCount(person.id, 1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12h14M12 5v14" />
            </svg>
          </button>
        </span>
      )}
    </li>
  );
}

export default function App() {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [flashId, setFlashId] = useState(null);
  const inputRef = useRef(null);
  const rowRefs = useRef(new Map());

  useEffect(() => {
    start();
  }, []);

  // Bring a newly added (or already existing) person into view.
  useEffect(() => {
    if (!flashId) return undefined;
    const row = rowRefs.current.get(flashId);
    if (row) row.scrollIntoView({ block: 'center' });
    const timer = setTimeout(() => setFlashId(null), 1600);
    return () => clearTimeout(timer);
  }, [flashId]);

  const name = cleanName(query);
  const key = nameKey(name);
  const visible = name
    ? state.people.filter((person) => nameKey(person.name).includes(key))
    : state.people;
  const exact = name ? state.people.find((person) => nameKey(person.name) === key) : null;

  function submit(event) {
    event.preventDefault();
    if (!name) return;
    const id = addPerson(name);
    setQuery('');
    setEditing(false);
    inputRef.current?.blur();
    setFlashId(id);
  }

  function clearQuery() {
    setQuery('');
    inputRef.current?.focus();
  }

  const peopleCount = state.people.length;

  return (
    <div className="app">
      <header className="header">
        <div className="header-inner">
          <div className="masthead">
            <img className="masthead-coin" src={dreidelCoin} alt="" draggable="false" />
            <div className="masthead-text">
              <h1>Shekels</h1>
            </div>
            {peopleCount > 0 && (
              <button
                type="button"
                className="text-button"
                aria-pressed={editing}
                onClick={() => setEditing((value) => !value)}>
                {editing ? 'Done' : 'Edit'}
              </button>
            )}
          </div>

          <form className="add" onSubmit={submit}>
            <div className="add-field">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find or add a name"
                aria-label="Find or add a name"
                maxLength={MAX_NAME_LENGTH}
                autoCapitalize="words"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
              />
              {query && (
                <button
                  type="button"
                  className="add-clear"
                  aria-label="Clear"
                  onClick={clearQuery}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              )}
            </div>
          </form>

          <Status
            loaded={state.loaded}
            live={state.live}
            pending={state.pending}
            sendFailing={state.sendFailing}
          />
        </div>
      </header>

      <main className="main">
        {name && !exact && (
          <button type="button" className="row row-add" onClick={submit}>
            <span className="row-name">Add “{name}”</span>
            <span className="step step-plus" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M5 12h14M12 5v14" />
              </svg>
            </span>
          </button>
        )}
        {visible.length > 0 && (
          <ul className="list">
            {visible.map((person) => (
              <Row
                key={person.id}
                person={person}
                editing={editing}
                flash={person.id === flashId}
                rowRef={(node) => {
                  if (node) rowRefs.current.set(person.id, node);
                  else rowRefs.current.delete(person.id);
                }}
              />
            ))}
          </ul>
        )}
        {peopleCount > 0 && !name && (
          <a className="text-button export" href="/api/export.xlsx" download>
            Export XLS
          </a>
        )}
      </main>
    </div>
  );
}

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
    text = `No connection. ${changes} saved on this phone, sending when it's back.`;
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

  useEffect(() => {
    if (!editing) setConfirming(false);
  }, [editing]);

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
              className="text-button text-button-strong"
              onClick={() => removePerson(person.id)}>
              Remove
            </button>
          </span>
        ) : (
          <span className="row-confirm">
            <span className="row-edit-count">{person.count}</span>
            <button type="button" className="text-button" onClick={() => setConfirming(true)}>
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

          <span className="coin" aria-label={`${person.count} drinks`}>
            <img className="coin-stars" src={coinStars} alt="" draggable="false" />
            <span key={person.count} className={`coin-number coin-digits-${digits}`}>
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
              <p>
                {state.total} {state.total === 1 ? 'drink' : 'drinks'} · {peopleCount}{' '}
                {peopleCount === 1 ? 'person' : 'people'}
              </p>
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
            <button type="submit" className="add-submit" disabled={!name}>
              {exact ? 'Show' : 'Add'}
            </button>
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
        {visible.length > 0 ? (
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
        ) : name ? (
          <p className="empty">
            No one called “{name}” yet. Tap Add to put them on the list.
          </p>
        ) : state.loaded ? (
          <p className="empty">No one yet. Type a name above to add the first person.</p>
        ) : (
          <p className="empty">Loading the list…</p>
        )}
      </main>
    </div>
  );
}

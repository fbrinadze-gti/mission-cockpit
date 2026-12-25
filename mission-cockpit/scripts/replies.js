// What the page may send back to Claude (v1.13.0): pairing codes, the cards waiting for an answer, and notes.
// Memory only, and no HTTP: the question, plan and note text here never reaches the event log, the API or the team board.
'use strict';
const crypto = require('crypto');

// The only prompts that may become a card. A shell permission never does: it stays in the terminal.
const TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const CODE_MS = 2 * 60e3, MAX_CODES = 5, MAX_WRONG = 5;
const MAX_CARDS = 20, MAX_QUEUED = 20, KEEP_NOTES = 60; // per session
const MAX_REPLY = 4000, MAX_NOTE = 2000;
const HOLD_MS = 24 * 3600e3; // the hooks' own timeout: a request held longer is an orphan
// A note is handed over by a hook that runs beside the Stop event's own, so a stop this soon after is that same turn ending.
const SAME_STOP_MS = 3000;
// Main-thread events that show Claude moved on after a note was handed over. Starts only: a call that ends may
// have been running before it. ponytail: Read and Edit post no start, so a turn of only those shows at its stop.
const PROGRESS = new Set(['prompt', 'tool_start', 'agent_launch', 'stop']);
const LATE_MS = 3000; // how far apart a prompt's ask and its end can arrive in the wrong order

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// What the user typed, for Claude and its terminal: no control characters but newline and tab.
const plain = v => (typeof v !== 'string' ? v : v.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''));
const isText = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max;

// The parts of the tool's input the page shows, or null when it doesn't have the expected shape.
function cardBody(tool, input) {
  if (!TOOLS.has(tool) || !isObj(input)) return null;
  if (tool === 'ExitPlanMode') return typeof input.plan === 'string' ? { plan: input.plan } : null;
  const qs = input.questions;
  if (!Array.isArray(qs) || !qs.length || new Set(qs.map(q => q && q.question)).size < qs.length) return null; // answers are keyed by the question's text
  const strings = (o, keys) => Object.fromEntries(keys.filter(k => typeof o[k] === 'string').map(k => [k, o[k]]));
  if (!qs.every(q => isObj(q) && typeof q.question === 'string' && Array.isArray(q.options) && q.options.length &&
    q.options.every(o => isObj(o) && typeof o.label === 'string'))) return null;
  return { questions: qs.map(q => ({ ...strings(q, ['question', 'header']), multiSelect: q.multiSelect === true,
    options: q.options.map(o => strings(o, ['label', 'description', 'preview'])) })) };
}

// The reply with only its known fields, or null when it doesn't fit the card.
function cleanReply(card, r) {
  if (!isObj(r)) return null;
  if (r.kind === 'released') return { kind: 'released' };
  if (card.tool === 'ExitPlanMode') {
    if (r.kind === 'approve') return { kind: 'approve' };
    const text = plain(r.text);
    return r.kind === 'sendback' && isText(text, MAX_REPLY) ? { kind: 'sendback', text } : null;
  }
  if (r.kind !== 'answer' || !Array.isArray(r.picks) || r.picks.length !== card.questions.length) return null;
  const picks = [];
  for (const [i, q] of card.questions.entries()) {
    const p = r.picks[i];
    if (!isObj(p)) return null;
    const options = p.options === undefined ? [] : p.options, text = p.text == null ? '' : plain(p.text);
    if (!Array.isArray(options) || new Set(options).size !== options.length) return null;
    if (!options.every(n => Number.isInteger(n) && n >= 0 && n < q.options.length)) return null;
    if (typeof text !== 'string' || text.length > MAX_REPLY) return null;
    // Free text is a pick of its own, like the dialog's "Other".
    const n = options.length + (text.trim() ? 1 : 0);
    if (!n || (n > 1 && !q.multiSelect)) return null;
    picks.push({ options: [...options], text: text.trim() ? text : '' });
  }
  return { kind: 'answer', picks };
}

function create({ now = Date.now, onChange = () => {} } = {}) {
  const pairs = new Map();   // ticket -> {code, t, granted}
  let wrong = 0;             // wrong codes since the last time none was open
  const cards = new Map();   // id -> {card, resolve}
  const answered = new Set(); // sid, agent and tool of cards already closed here, whose tool has yet to settle
  const settled = new Map(); // the same -> when a tool settled that never had a card
  const noteLists = new Map(); // sid -> [{id, text, task, state, sentAt}]
  const waiters = new Map(); // sid -> {sid, t, got, done}
  const reachable = new Set(); // sessions that have had a waiter: the only ones a note can get to

  /* ---------- pairing ---------- */
  function openCodes() {
    for (const [ticket, p] of pairs) if (now() - p.t >= CODE_MS) pairs.delete(ticket);
    const open = [...pairs].filter(([, p]) => !p.granted);
    if (!open.length) wrong = 0;
    return open;
  }
  function pairStart() {
    const open = openCodes();
    if (open.length >= MAX_CODES) pairs.delete(open.shift()[0]); // the oldest makes room
    let code;
    do code = String(crypto.randomInt(1e6)).padStart(6, '0'); while (open.some(([, p]) => p.code === code));
    const ticket = crypto.randomBytes(32).toString('hex');
    pairs.set(ticket, { code, t: now(), granted: false });
    return { code, ticket };
  }
  function pairConfirm(code) {
    const open = openCodes(), hit = open.find(([, p]) => p.code === code);
    if (hit) { hit[1].granted = true; hit[1].t = now(); return true; } // the page has 2 more minutes to collect it
    if (open.length && ++wrong >= MAX_WRONG) { for (const [ticket] of open) pairs.delete(ticket); wrong = 0; }
    return false;
  }
  // 'granted' is said once: the ticket is spent.
  function pairPoll(ticket) {
    openCodes();
    const p = pairs.get(ticket);
    if (!p) return 'expired';
    if (!p.granted) return 'waiting';
    pairs.delete(ticket);
    return 'granted';
  }

  /* ---------- cards ---------- */
  const keyOf = (sid, agent, tool) => JSON.stringify([sid, agent || null, tool]);
  // -> { id, card, done }; id is null, with no card, when the prompt was over before its hook got here: nothing opens.
  function ask({ sid, agent, tool, input } = {}) {
    const body = cardBody(tool, input);
    if (!body || !isText(sid, 200) || !(agent == null || isText(agent, 200))) throw new Error('not a question or a plan');
    const key = keyOf(sid, agent, tool), at = settled.get(key), older = pending().filter(c => keyOf(c.sid, c.agent, c.tool) === key);
    if (pending().filter(c => c.sid === sid).length - older.length >= MAX_CARDS) throw new Error('too many open cards');
    settled.delete(key);
    if (now() - at < LATE_MS) return { id: null, done: Promise.resolve({ kind: 'released' }) };
    for (const c of older) take(c.id, { kind: 'released' }); // one prompt at a time: Claude has moved on from it
    // Random, so an id from before a restart can never name another question.
    const card = { id: crypto.randomUUID(), sid, agent: agent || null, tool, t: now(), ...body };
    const done = new Promise(resolve => cards.set(card.id, { card, resolve }));
    onChange();
    return { id: card.id, card, done };
  }
  function take(id, r) { const c = cards.get(id); cards.delete(id); c.resolve(r); }
  function reply(id, r) {
    const c = cards.get(id);
    if (!c) return 'gone';
    const ok = cleanReply(c.card, r);
    if (!ok) return 'invalid';
    take(id, ok);
    if (ok.kind !== 'sendback') answered.add(keyOf(c.card.sid, c.card.agent, c.card.tool)); // a denied tool never settles
    onChange();
    return 'ok';
  }
  function pending() { return [...cards.values()].map(c => c.card); }

  /* ---------- notes ---------- */
  function addNote({ sid, task, text } = {}) {
    text = plain(text);
    if (!isText(sid, 200)) throw new Error('a note needs a session');
    if (!isText(text, MAX_NOTE)) throw new Error('a note needs 1 to ' + MAX_NOTE + ' characters');
    if (task != null && !/^[\w:.-]{1,40}$/.test(String(task))) throw new Error('bad task');
    const list = noteLists.get(sid) || [];
    if (list.filter(n => n.state === 'queued').length >= MAX_QUEUED) throw new Error('too many queued notes');
    if (list.length >= KEEP_NOTES) list.splice(list.findIndex(n => n.state !== 'queued'), 1);
    const n = { id: crypto.randomUUID(), text, task: task == null ? null : String(task), state: 'queued', sentAt: 0 };
    list.push(n);
    noteLists.set(sid, list);
    if (!deliver(sid)) onChange();
    return n.id;
  }
  // Hand the queued notes to the session's waiter, if both are there.
  function deliver(sid) {
    const w = waiters.get(sid), queued = (noteLists.get(sid) || []).filter(n => n.state === 'queued');
    if (!w || !queued.length) return false;
    for (const n of queued) { n.state = 'sent'; n.sentAt = now(); }
    w.done(queued);
    onChange();
    return true;
  }
  // One waiter per session: a newer one releases the older with no notes. Aborting the signal means the
  // waiter's connection dropped before it got its answer: what it was handed goes back in the queue.
  function waitNotes(sid, signal) {
    if (!isText(sid, 200)) throw new Error('a waiter needs a session');
    if (waiters.has(sid)) waiters.get(sid).done([]);
    if (!reachable.has(sid)) { reachable.add(sid); onChange(); }
    return new Promise(resolve => {
      const w = { sid, t: now(), got: [], done(list) {
        waiters.delete(sid);
        w.got = list;
        resolve(list.map(({ id, text, task }) => ({ id, text, task })));
      } };
      waiters.set(sid, w);
      if (signal) signal.addEventListener('abort', () => {
        if (waiters.get(sid) === w) return w.done([]);
        const back = w.got.filter(n => n.state === 'sent');
        if (!back.length) return;
        for (const n of back) n.state = 'queued';
        if (!deliver(sid)) onChange();
      }, { once: true });
      deliver(sid);
    });
  }
  function notes(sid) { return (noteLists.get(sid) || []).map(({ id, text, task, state }) => ({ id, text, task, state })); }
  function allNotes() { return Object.fromEntries([...noteLists.keys()].map(sid => [sid, notes(sid)])); }

  /* ---------- events ---------- */
  // Every recorded event passes here: it withdraws cards nobody can answer any more and marks notes picked up.
  function settle(ev) {
    const t = typeof ev.t === 'number' ? ev.t : now(), ended = ev.kind === 'session_end';
    // Hooks post in parallel, so an event from before the card was opened is about an earlier prompt.
    // Claude's own stop or Esc leaves a sub-agent's card: it runs in the background, or its hook's connection closes.
    const turnOver = ev.kind === 'stop' || (ev.kind === 'interrupt' && !ev.agent); // a sub-agent's Esc is not Claude's
    const over = c => ended || (c.t <= t && (ev.kind === 'prompt' || (turnOver && !c.agent) ||
      (ev.kind === 'tool' && ev.name === c.tool && (ev.agent || null) === c.agent) ||
      (ev.kind === 'agent_stop' && !!c.agent && ev.agent_id === c.agent)));
    let gone = pending().filter(c => c.sid === ev.sid && over(c));
    if (ev.kind === 'tool' && TOOLS.has(ev.name)) {
      const key = keyOf(ev.sid, ev.agent, ev.name);
      // Nobody's end yet: it belongs to a card opened a moment too late, or to an ask still on its way.
      if (!answered.delete(key) && !gone.length) {
        gone = pending().filter(c => keyOf(c.sid, c.agent, c.tool) === key && c.t - t < LATE_MS);
        if (!gone.length) settled.set(key, now());
      }
    }
    for (const c of gone) take(c.id, { kind: 'released' });
    let changed = gone.length > 0;
    if (ended && waiters.has(ev.sid)) waiters.get(ev.sid).done([]);
    if (ended) reachable.delete(ev.sid);
    if (ended && noteLists.delete(ev.sid)) changed = true;
    if (ended || ev.kind === 'prompt' || turnOver) { // the turn is over: nothing is left to match
      for (const k of [...answered, ...settled.keys()]) if (JSON.parse(k)[0] === ev.sid) { answered.delete(k); settled.delete(k); }
    }
    if (!ev.agent && PROGRESS.has(ev.kind)) {
      for (const n of noteLists.get(ev.sid) || []) {
        if (n.state === 'sent' && t > n.sentAt + (ev.kind === 'stop' ? SAME_STOP_MS : 0)) { n.state = 'picked'; changed = true; }
      }
    }
    if (changed) onChange();
  }
  // Is a request held open for a session that is still going? Keeps the server up.
  function held(alive) { return [...pending(), ...waiters.values()].some(x => now() - x.t < HOLD_MS && alive(x.sid)); }

  return { pairStart, pairConfirm, pairPoll, ask, reply, settle, pending, addNote, waitNotes, notes, allNotes, canNote: sid => reachable.has(sid), held };
}

module.exports = { create, TOOLS };

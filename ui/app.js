// The review page. Plain DOM, no framework: state lives in `S`, each file renders its own table,
// and every change that should survive a reload goes to the server as a draft.
(function () {
  'use strict';

  const HL = window.DifficodeHighlight;
  const $ = (id) => document.getElementById(id);
  const main = $('files');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    chevron: 'M6 3.5 10.5 8 6 12.5',
    comment: 'M2.5 3h11v8H7.5l-3 2.5V11h-2z',
    check: 'M3 8.5 6.5 12 13 4.5',
    tree: 'M2.5 3.5h6M4 6v6.5h3M4 8.5h3M9 8.5h4.5M9 12.5h4.5',
    arrow: 'M3 8h9.5M9 4.5 12.5 8 9 11.5',
    branch: 'M5 5.4v5.2M5 2.2a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2M5 10.6a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2M11 3.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2M11 6.6C11 9 5 8.2 5 10.6',
  };
  const STEP = 20; // lines revealed per click on a long gap
  const SMALL_GAP = 40; // gaps up to this size open in one click
  const LINE = 24; // height of a line in app.css, to keep room for files that are not drawn yet
  const HEAVY_ROWS = 1500; // larger diffs start collapsed
  const SENT_LABEL = { approve: 'Approved', changes: 'Changes requested', comment: 'Comments only' };

  /** Creates an element. `class`, `dataset` and `on*` are special; true/false toggle an attribute. */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'hidden') el[key] = value;
      else el.setAttribute(key, value === true ? '' : value);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }
  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'i');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  /** Keys pressed while an input method composes a word belong to it. Safari reports only the key code. */
  const composing = (e) => e.isComposing || e.keyCode === 229;
  const uid = (prefix) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  function pref(key, fallback) {
    try {
      return localStorage.getItem(`difficode-${key}`) || fallback;
    } catch (_) {
      return fallback;
    }
  }
  function setPref(key, value) {
    try {
      localStorage.setItem(`difficode-${key}`, value);
    } catch (_) {
      /* the choice then lasts for this page only */
    }
  }

  // --- Server ---------------------------------------------------------------------------------

  async function call(method, url, body, options) {
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        ...options,
      });
    } catch (_) {
      const err = new Error('difficode is not answering.');
      err.offline = true;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed with status ${res.status}.`);
      err.status = res.status;
      throw err;
    }
    return data;
  }
  const api = window.DifficodeDemo || {
    load: () => call('GET', '/api/review'),
    file: (path) => call('GET', `/api/file?path=${encodeURIComponent(path)}`),
    saveDraft: (draft) => call('PUT', '/api/draft', draft),
    submit: (review) => call('POST', '/api/submit', review),
    undo: () => call('POST', '/api/undo', {}),
    send: () => call('POST', '/api/send', {}),
    state: () => call('GET', '/api/state'),
    changed: () => call('GET', '/api/changed'),
    refresh: () => call('POST', '/api/refresh', {}),
  };

  // --- State ----------------------------------------------------------------------------------

  const S = {
    model: null,
    files: [],
    byPath: new Map(),
    view: pref('view', 'unified'),
    viewed: new Set(),
    collapsed: new Set(),
    closedDirs: new Set(),
    threads: [],
    since: null, // what changed since the last review, when there was one
    scope: 'all', // or 'since': only what changed since the last review
    composer: null, // { path, start, end, text } for a new thread
    summary: '',
    verdict: null,
    current: null,
    tab: 'files',
    filter: '',
    lastAnchor: null,
    focus: null, // selector to focus after the next render
    phase: 'review',
    markdown: '',
    saveFailed: false,
    unsaved: false,
    leaving: false,
    revision: undefined,
    guessed: false, // the verdict is what the dialog suggested
  };

  const mine = (t) => t.comments.some((c) => c.author === 'you');
  /** Open since a review the agent already got. */
  const carried = (t) => t.comments.some((c) => c.sent);
  const isNew = (t, c) => c.author === 'agent' && !c.sent && carried(t);
  /** The agent had the last word on what it got. A comment that is not sent yet does not count. */
  const answered = (t) => {
    const got = t.comments.filter((c) => c.sent || c.author === 'agent');
    return got.length > 0 && got[got.length - 1].author === 'agent';
  };
  const shownFiles = () => S.files.filter((f) => !f.hidden);
  const fileThreads = (f) => S.threads.filter((t) => t.path === f.path);

  const TAB = uid('tab');
  function payload(verdict = S.verdict) {
    return {
      hash: S.model.hash, // the code these lines belong to
      revision: S.revision, // the review as this tab knows it
      tab: TAB,
      verdict,
      summary: S.summary,
      viewed: [...S.viewed],
      threads: S.threads.map((t) => ({
        id: t.id,
        path: t.path,
        start: t.start,
        end: t.end,
        resolved: t.resolved,
        outdated: t.outdated,
        quote: quoteFor(t),
        comments: t.comments.map(({ _edit, ...c }) => c),
      })),
    };
  }

  let saveTimer = 0;
  let saving = Promise.resolve();
  let saves = 0; // goes up when a save starts and when it ends
  function save() {
    S.unsaved = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }
  /** One save after another, because each has to name what the one before it stored. */
  function saveNow() {
    clearTimeout(saveTimer);
    saving = saving.then(async () => {
      if (S.phase !== 'review' || !S.unsaved) return;
      S.unsaved = false;
      saves++;
      try {
        S.revision = (await api.saveDraft(payload())).revision;
        if (S.saveFailed) {
          S.saveFailed = false;
          banner('save');
        }
      } catch (err) {
        S.unsaved = true;
        S.saveFailed = true;
        banner(
          'save',
          err.offline
            ? 'Changes are not being saved: difficode stopped answering. Keep this tab open and check the terminal.'
            : `Changes are not being saved: ${err.message}`,
        );
      }
      saves++;
    });
    return saving;
  }

  /** The page goes away, so the last change is sent in a way that outlives it. */
  window.addEventListener('pagehide', () => {
    if (!S.unsaved || S.phase !== 'review' || S.leaving || api.demo) return;
    // The browser may keep the page and show it again, and it goes on from what was stored here.
    call('PUT', '/api/draft', payload(), { keepalive: true }).then((stored) => (S.revision = stored.revision), () => {});
  });
  // Browsers send no more than 64 KB from a page that is gone.
  const fitsLastCall = () => new Blob([JSON.stringify(payload())]).size < 60_000;
  window.addEventListener('beforeunload', (e) => {
    if (S.phase !== 'review' || !S.model || S.leaving || api.demo) return;
    if (!unfinishedCount() && !S.saveFailed && !(S.unsaved && !fitsLastCall())) return;
    e.preventDefault();
    e.returnValue = ''; // Safari before 17 asks only with this
  });
  function reload() {
    S.leaving = true; // the reviewer was asked already
    location.reload();
  }

  // --- Diff model -----------------------------------------------------------------------------

  // A file is a list of blocks: visible rows, and gaps of unchanged lines that can be revealed.
  function buildBlocks(hunks, expandable) {
    const blocks = [];
    let nextNew = 1;
    let nextOld = 1;
    for (const hunk of hunks) {
      if (expandable && hunk.newStart > nextNew) {
        blocks.push({ type: 'gap', from: nextNew, to: hunk.newStart - 1, delta: nextOld - nextNew });
      }
      blocks.push({ type: 'rows', rows: hunk.rows.slice(), section: hunk.section });
      nextNew = hunk.newStart + hunk.newLines;
      nextOld = hunk.oldStart + hunk.oldLines;
    }
    // The file's length is unknown until its text is fetched, so the last gap starts open-ended.
    if (expandable) blocks.push({ type: 'gap', from: nextNew, to: Infinity, delta: nextOld - nextNew });
    return blocks;
  }

  function tidyBlocks(blocks) {
    const out = [];
    for (const block of blocks) {
      if (block.type === 'gap' && block.from > block.to) continue;
      const last = out[out.length - 1];
      if (block.type === 'rows' && last && last.type === 'rows') last.rows.push(...block.rows);
      else out.push(block);
    }
    return out;
  }

  // Since the last review, a removed line is one of that round. The old file never had it, so it takes no comments.
  const rowKey = (row) => (row.t !== 'del' ? `n${row.n}` : row.past ? `past${row.o}` : `o${row.o}`);
  const anchorKey = (a) => `${a.side === 'old' ? 'o' : 'n'}${a.line}`;
  const anchorOf = (row) => (row.t === 'del' ? { side: 'old', line: row.o } : { side: 'new', line: row.n });

  /** The rows of a list of blocks, and where each line is among them. */
  function indexRows(blocks) {
    const flat = [];
    const runs = []; // where a piece without hidden lines starts
    for (const block of blocks) {
      if (block.type !== 'rows') continue;
      runs.push(flat.length);
      for (const row of block.rows) flat.push(row);
    }
    const keys = new Map();
    flat.forEach((row, i) => keys.set(rowKey(row), i));
    flat.forEach((row, i) => {
      if (row.t === 'ctx' && !row.past && !keys.has(`o${row.o}`)) keys.set(`o${row.o}`, i);
    });
    return { flat, keys, runs };
  }

  /** Rebuilds the flat row list and where each of the file's threads sits in it. */
  function indexFile(f) {
    Object.assign(f, indexRows(f.blocks));
    f.threadsAt = new Map();
    f.loose = [];
    for (const t of fileThreads(f)) {
      const loc = locate(f, t);
      t._loc = loc;
      if (!loc) f.loose.push(t);
      else if (f.threadsAt.has(loc[1])) f.threadsAt.get(loc[1]).push(t);
      else f.threadsAt.set(loc[1], [t]);
    }
  }

  function locate(f, anchored) {
    if (!anchored.start || !anchored.end) return null;
    const a = f.keys.get(anchorKey(anchored.start));
    const b = f.keys.get(anchorKey(anchored.end));
    if (a === undefined || b === undefined) return null;
    return [Math.min(a, b), Math.max(a, b)];
  }

  function quoteFor(t) {
    const f = t.path ? S.byPath.get(t.path) : null;
    if (!f || !f.flat) return t.quote || [];
    // The agent gets the lines as they are in the whole change, whatever part of it is shown now.
    const whole = f.blocks === f.allBlocks ? f : indexRows(f.allBlocks);
    const source = locate(whole, t) ? whole : f;
    const loc = locate(source, t);
    if (!loc) return t.quote || [];
    // For a long range, the lines next to the comment say the most.
    // Lines from both sides of hidden ones would read as if they followed each other.
    const run = source.runs.filter((i) => i <= loc[1]).pop();
    const from = Math.max(loc[0], loc[1] - 39, run);
    // The server keeps this much of a line. One of a minified file can be megabytes long.
    return source.flat.slice(from, loc[1] + 1).map((row) => ({ t: row.t, s: row.s.slice(0, 2000) }));
  }

  function lineLabel(t, capital) {
    if (!t.start) return t.outdated ? 'changed code' : capital ? 'Whole file' : 'whole file';
    const { start, end } = t;
    const text =
      start.side !== end.side
        ? `${start.side} line ${start.line} to ${end.side} line ${end.line}`
        : start.line === end.line
        ? `line ${end.line}`
        : `lines ${start.line}–${end.line}`;
    return capital ? text[0].toUpperCase() + text.slice(1) : text;
  }

  // Marks the part of a changed line that differs from the line it replaced.
  function pairEmphasis(rows) {
    const map = new Map();
    let i = 0;
    while (i < rows.length) {
      if (rows[i].t !== 'del') {
        i++;
        continue;
      }
      let d = i;
      while (d < rows.length && rows[d].t === 'del') d++;
      let a = d;
      while (a < rows.length && rows[a].t === 'add') a++;
      if (d - i === a - d) {
        for (let k = 0; k < d - i; k++) emphasize(map, rows[i + k], rows[d + k]);
      }
      i = a;
    }
    return map;
  }
  function emphasize(map, oldRow, newRow) {
    const s = oldRow.s;
    const t = newRow.s;
    const max = Math.min(s.length, t.length);
    let p = 0;
    while (p < max && s[p] === t[p]) p++;
    let q = 0;
    while (q < max - p && s[s.length - 1 - q] === t[t.length - 1 - q]) q++;
    if (p === s.length && p === t.length) return;
    // Grow the changed part to whole words: "St[ring]" against "St[atus]" reads worse than the full names.
    const word = (ch) => ch !== undefined && /[\w$]/.test(ch);
    while (p > 0 && word(s[p - 1]) && (word(s[p]) || word(t[p]))) p--;
    while (q > 0 && word(s[s.length - q]) && (word(s[s.length - q - 1]) || word(t[t.length - q - 1]))) q--;
    const indent = Math.min(p, s.length - s.trimStart().length);
    const longest = Math.max(s.trim().length, t.trim().length);
    // Lines that share little are simply different; marking most of both would add noise.
    if (p + q - indent < 0.35 * longest) return;
    map.set(oldRow, [p, s.length - q]);
    map.set(newRow, [p, t.length - q]);
  }

  // --- Text -----------------------------------------------------------------------------------

  /** Comment text: line breaks kept, `inline code` and ``` fences shown as code. Nothing is parsed as HTML. */
  function richText(text) {
    const box = h('div', { class: 'text' });
    const inline = (part) => {
      let done = 0;
      // As in Markdown, a run of backticks ends at the next run of the same length.
      const runs = [...part.matchAll(/`+/g)];
      for (let i = 0; i < runs.length; i++) {
        const [ticks] = runs[i];
        let end = i + 1;
        while (end < runs.length && runs[end][0].length !== ticks.length) end++;
        if (end === runs.length) continue;
        box.append(part.slice(done, runs[i].index), h('code', {}, part.slice(runs[i].index + ticks.length, runs[end].index)));
        done = runs[end].index + ticks.length;
        i = end;
      }
      box.append(part.slice(done));
    };
    let code = null; // the lines of an open fence
    let plain = [];
    for (const line of text.split('\n')) {
      if (code && /^\s*```\s*$/.test(line)) {
        box.append(h('pre', {}, h('code', {}, code.join('\n'))));
        code = null;
      } else if (code) code.push(line);
      else if (/^\s*```[^`]*$/.test(line)) {
        if (plain.length) inline(`${plain.join('\n')}\n`);
        plain = [];
        code = [];
      } else plain.push(line);
    }
    if (code) box.append(h('pre', {}, h('code', {}, code.join('\n'))));
    inline(plain.join('\n'));
    return box;
  }

  function timeLabel(at) {
    if (!at) return '';
    const minutes = Math.floor((Date.now() - at) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const date = new Date(at);
    const sameDay = new Date().toDateString() === date.toDateString();
    return sameDay
      ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  const FITS = CSS.supports('field-sizing', 'content');
  function autosize(area) {
    if (FITS) return; // the stylesheet does it
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
  }
  function textArea(attrs, onInput, onSubmit, onCancel) {
    const area = h('textarea', {
      name: 'comment', // browsers warn about fields without one
      rows: 1,
      ...attrs,
      oninput: () => {
        autosize(area);
        onInput(area.value);
        const drop = area.parentElement.querySelector(':scope > .row-actions .drop');
        if (drop && drop.dataset.sure) keepText(drop);
      },
      onkeydown: (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          onSubmit();
        } else if (e.key === 'Escape' && onCancel && !composing(e)) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) onCancel(); // a key that is held down is one press
        }
      },
    });
    queueMicrotask(() => requestAnimationFrame(() => area.isConnected && autosize(area)));
    return area;
  }

  // --- Threads --------------------------------------------------------------------------------

  /** The control a comment started from, so the keyboard continues there when its box closes. */
  function placeOf(anchored) {
    const f = S.byPath.get(anchored.path);
    if (!f) return null;
    const at = f.keys && locate(f, anchored);
    return at ? `#file-${f.idx} .ln[data-i="${at[1]}"]` : `#file-${f.idx} .on-file`;
  }

  function rerender(pathOrNull) {
    const f = pathOrNull ? S.byPath.get(pathOrNull) : null;
    if (f) {
      renderThreadCount(f);
      renderFile(f);
    } else renderNotes();
    queueFind();
    renderRound();
    renderSide();
    updateTop();
    if (S.focus) {
      const el = document.querySelector(S.focus);
      S.focus = null;
      if (el) {
        el.focus({ preventScroll: true });
        // A comment on a line near the bottom would otherwise open below the fold.
        const box = el.closest('.composer');
        if (box) box.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function commentEl(t, c) {
    const editing = c._edit !== undefined;
    const el = h('li', { class: 'comment', dataset: { comment: c.id } });
    const tools = h('span', { class: 'tools' });
    // What the agent already got stays as it was sent.
    if (c.author === 'you' && !c.sent && !editing) {
      tools.append(
        h('button', {
          class: 'btn quiet',
          type: 'button',
          dataset: { edit: c.id },
          onclick: () => {
            c._edit = c.body;
            S.focus = `[data-comment="${c.id}"] .edit`;
            rerender(t.path);
          },
        }, 'Edit'),
        h('button', {
          class: 'btn quiet',
          type: 'button',
          onclick: (e) => {
            // Two clicks: the first one arms the button, so a slip does not lose a comment.
            const button = e.currentTarget;
            if (button.dataset.armed) return removeComment(t, c);
            button.dataset.armed = '1';
            const reply = t.comments.length === 1 && (t._reply || '').trim(); // it goes with the thread
            button.textContent = reply ? 'Delete, and your reply?' : 'Delete for good?';
            // Not `blur`: Safari does not focus a clicked button, and blurs a focused one before its click.
            const armed = new AbortController();
            const disarm = (event) => {
              if (button.contains(event.target)) return;
              armed.abort();
              delete button.dataset.armed;
              button.textContent = 'Delete';
            };
            document.addEventListener('pointerdown', disarm, { signal: armed.signal });
            document.addEventListener('focusin', disarm, { signal: armed.signal });
          },
        }, 'Delete'),
      );
    }
    el.append(
      h('header', {},
        h('span', { class: `who ${c.author}` }, c.author === 'agent' ? 'Agent' : 'You'),
        isNew(t, c) ? h('span', { class: 'tag new' }, 'New') : null,
        c.at ? h('time', { datetime: new Date(c.at).toISOString() }, timeLabel(c.at)) : null,
        tools,
      ),
    );
    if (!editing) {
      el.append(richText(c.body));
      return el;
    }
    const saveEdit = () => {
      const body = c._edit.trim();
      if (!body) return;
      c.body = body;
      delete c._edit;
      S.focus = `[data-edit="${c.id}"]`;
      rerender(t.path);
      save();
    };
    const cancelEdit = () => {
      if (!sureToDrop(el, c._edit.trim() !== c.body)) return;
      delete c._edit;
      S.focus = `[data-edit="${c.id}"]`;
      rerender(t.path);
    };
    el.append(
      textArea({ class: 'edit', value: c._edit, 'aria-label': 'Edit comment' }, (v) => (c._edit = v), saveEdit, cancelEdit),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn ink', type: 'button', onclick: saveEdit }, 'Save'),
        h('button', { class: 'btn quiet drop', type: 'button', onclick: cancelEdit }, 'Cancel'),
      ),
    );
    return el;
  }

  /** Dropping typed text takes two presses, so a slip does not lose it. True when it may go. */
  function sureToDrop(box, typed) {
    if (!typed) return true;
    const button = box && box.querySelector('.drop');
    if (!button) return false;
    $('said').textContent = '';
    if (button.dataset.sure) return true;
    button.dataset.sure = '1';
    button.textContent = 'Discard the text?';
    $('said').textContent = 'Discard the text? Press again to discard it.';
    button.scrollIntoView({ block: 'nearest' });
    return false;
  }
  function keepText(button) {
    delete button.dataset.sure;
    button.textContent = 'Cancel';
    $('said').textContent = '';
  }
  // Going on elsewhere is an answer too: the next Escape asks again.
  for (const type of ['pointerdown', 'focusin']) {
    document.addEventListener(type, (e) => {
      for (const button of document.querySelectorAll('.drop[data-sure]')) {
        if (!button.closest('.row-actions').parentElement.contains(e.target)) keepText(button);
      }
    });
  }

  function removeComment(t, c) {
    t.comments = t.comments.filter((x) => x !== c);
    S.focus = `[data-thread="${t.id}"]`;
    if (t.comments.length === 0) {
      S.threads = S.threads.filter((x) => x !== t);
      S.focus = placeOf(t);
    }
    rerender(t.path);
    save();
  }

  const threadPlace = (t) => (t.path ? `${t.path.slice(t.path.lastIndexOf('/') + 1)}, ${lineLabel(t)}` : 'the whole change');

  /** The code a thread is about, when it is not in the lines shown. */
  function quoted(rows, label) {
    if (!rows.length) return '';
    const sign = { add: '+', del: '−', ctx: ' ' };
    return h('pre', { class: 'old-code', role: 'group', 'aria-label': label }, rows.map((r) => h('span', {}, `${sign[r.t]} ${r.s}\n`)));
  }

  function threadEl(t) {
    const el = h('article', { class: `thread${t.resolved ? ' resolved' : ''}`, dataset: { thread: t.id }, tabindex: '-1', 'aria-label': `Thread on ${threadPlace(t)}` });
    const note = [
      carried(t) && !t.resolved ? `From your last review${answered(t) ? '' : ', not answered by the agent'}` : '',
      t.outdated ? `Was on ${t.outdated}` : t.path && t.start && !t._loc ? `On ${lineLabel(t)}, outside the lines shown` : '',
    ].filter(Boolean);
    if (note.length) el.append(h('p', { class: 'anchor-note' }, note.join(' · ')));

    const setResolved = (value) => {
      t.resolved = value;
      t._open = false;
      S.focus = `[data-thread="${t.id}"] .resolve`;
      rerender(t.path);
      save();
    };
    if (t.resolved) {
      el.append(
        h('div', { class: 'resolved-line' },
          icon('check'),
          h('span', {}, 'Resolved'),
          h('span', { class: 'snippet' }, t.comments[0].body.split('\n')[0]),
          h('button', {
            class: 'btn quiet peek',
            type: 'button',
            'aria-expanded': String(!!t._open),
            onclick: () => {
              t._open = !t._open;
              S.focus = `[data-thread="${t.id}"] .peek`;
              rerender(t.path);
            },
          }, t._open ? 'Hide' : 'Show'),
          h('button', { class: 'btn quiet resolve', type: 'button', onclick: () => setResolved(false) }, 'Reopen'),
        ),
      );
      if (!t._open) return el;
    }
    if (t.outdated && t.quote && t.quote.length) el.append(quoted(t.quote, 'The code when you commented'));
    else if (S.scope === 'since' && t.start && !t._loc) el.append(quoted(quoteFor(t), 'The code of this thread'));
    el.append(h('ol', { class: 'comments' }, t.comments.map((c) => commentEl(t, c))));
    if (t.resolved) return el;

    const reply = () => {
      const body = (t._reply || '').trim();
      if (!body) return;
      t.comments.push({ id: uid('c'), author: 'you', body, at: Date.now() });
      t._reply = '';
      S.focus = `[data-thread="${t.id}"] .reply`;
      rerender(t.path);
      save();
    };
    const send = h('button', { class: 'btn ink', type: 'button', disabled: !(t._reply || '').trim(), onclick: reply }, 'Reply');
    el.append(
      h('div', { class: 'thread-foot' },
        textArea(
          { class: 'reply', placeholder: 'Reply', 'aria-label': 'Reply', value: t._reply || '' },
          (v) => {
            t._reply = v;
            send.disabled = !v.trim();
          },
          reply,
        ),
        send,
        h('button', { class: 'btn quiet resolve', type: 'button', onclick: () => setResolved(true) }, 'Resolve'),
      ),
    );
    return el;
  }

  function composerEl() {
    const c = S.composer;
    const add = () => {
      const body = c.text.trim();
      if (!body) return;
      const t = { id: uid('t'), path: c.path, start: c.start, end: c.end, resolved: false, comments: [] };
      t.comments.push({ id: uid('c'), author: 'you', body, at: Date.now() });
      S.threads.push(t);
      S.composer = null;
      S.focus = `[data-thread="${t.id}"] .reply`;
      rerender(c.path);
      save();
    };
    const button = h('button', { class: 'btn ink', type: 'button', disabled: !c.text.trim(), onclick: add }, 'Add comment');
    return h('div', { class: 'composer' },
      h('p', { class: 'range' },
        lineLabel(c, true),
        // Said where it can be done right away, and never again after the first range.
        c.start && lineLabel(c) === `line ${c.end.line}` && pref('ranges', '') !== 'known'
          ? h('span', { class: 'drag-hint' }, ' · To include more lines, drag over their numbers')
          : null,
      ),
      textArea(
        { placeholder: 'Leave a comment', 'aria-label': `Comment on ${lineLabel(c)}`, value: c.text },
        (v) => {
          c.text = v;
          button.disabled = !v.trim();
        },
        add,
        dropComposer,
      ),
      h('div', { class: 'row-actions' },
        button,
        h('button', { class: 'btn quiet drop', type: 'button', onclick: dropComposer }, 'Cancel'),
        h('span', { class: 'hint' }, h('kbd', {}, MOD), ' ', h('kbd', {}, 'Enter'), ' adds it'),
      ),
    );
  }

  function dropComposer() {
    if (sureToDrop(document.querySelector('.composer'), S.composer.text.trim())) closeComposer();
  }

  function closeComposer() {
    const c = S.composer;
    S.composer = null;
    S.focus = placeOf(c);
    rerender(c.path);
  }

  function openComposer(f, start, end) {
    const text = S.composer ? S.composer.text : '';
    const previous = S.composer && S.composer.path !== f.path ? S.composer.path : null;
    S.composer = { path: f.path, start, end, text };
    S.focus = '.composer textarea';
    if (previous) renderFile(S.byPath.get(previous));
    rerender(f.path);
  }

  // --- Diff rendering -------------------------------------------------------------------------

  function fillCode(td, row, lang, st, emph) {
    let pos = 0;
    for (const [text, cls] of HL.tokenize(row.s, lang, st)) {
      const start = pos;
      pos += text.length;
      const put = (piece, strong) => {
        if (!piece) return;
        const name = [cls, strong ? 'x' : ''].filter(Boolean).join(' ');
        td.append(name ? h('span', { class: name }, piece) : piece);
      };
      if (!emph || pos <= emph[0] || start >= emph[1]) {
        put(text, false);
        continue;
      }
      const a = Math.max(emph[0] - start, 0);
      const b = Math.min(emph[1] - start, text.length);
      put(text.slice(0, a), false);
      put(text.slice(a, b), true);
      put(text.slice(b), false);
    }
    if (row.noEol) td.append(h('span', { class: 'noeol' }, 'no newline at end of file'));
  }

  function lineButton(idx, line) {
    return h('button', { class: 'ln', type: 'button', dataset: { i: idx }, 'aria-label': `Comment on line ${line}` }, String(line));
  }
  const SIGN = { add: '+', del: '−', ctx: '' };

  function stateFor(row, st) {
    if (row.t === 'del') return st.o;
    return st.n;
  }
  function afterRow(row, st) {
    // An unchanged line reads the same on both sides, so the old side follows the new one.
    if (row.t === 'ctx') st.o = { ...st.n };
  }

  function unifiedRow(f, row, idx, st, emph) {
    const kind = row.t === 'ctx' ? '' : ` ${row.t}`;
    const numOld = h('td', { class: `num bar${kind}` });
    const numNew = h('td', { class: `num${kind}` });
    if (row.t === 'del') numOld.append(row.past ? h('span', {}, String(row.o)) : lineButton(idx, row.o));
    else {
      if (row.t === 'ctx') numOld.append(h('span', {}, String(row.o)));
      numNew.append(lineButton(idx, row.n));
    }
    const code = h('td', { class: `code${kind}`, 'data-s': SIGN[row.t] });
    fillCode(code, row, f.lang, stateFor(row, st), emph);
    afterRow(row, st);
    const tr = h('tr', { class: 'row', dataset: { i: idx } }, numOld, numNew, code);
    f.cells[idx] = { tr, bar: numOld, tds: [numOld, numNew, code] };
    return tr;
  }

  function splitRow(f, left, li, right, ri, st, emph) {
    const tr = h('tr', { class: 'row' });
    const side = (row, idx, isLeft) => {
      if (!row) return [h('td', { class: `num blank${isLeft ? ' bar' : ''}` }), h('td', { class: `code blank${isLeft ? ' left' : ''}` })];
      const kind = row.t === 'ctx' ? '' : ` ${row.t}`;
      const num = h('td', { class: `num${isLeft ? ' bar' : ''}${kind}` });
      if (isLeft && (row.t === 'ctx' || row.past)) num.append(h('span', {}, String(row.o)));
      else num.append(lineButton(idx, isLeft ? row.o : row.n));
      const code = h('td', { class: `code${isLeft ? ' left' : ''}${kind}`, 'data-s': SIGN[row.t] });
      fillCode(code, row, f.lang, isLeft ? st.o : st.n, emph.get(row));
      return [num, code];
    };
    if (left && left === right) {
      // Unchanged line: both sides start from the new side's state and end on it.
      const before = { ...st.n };
      const r = side(right, ri, false);
      st.o = before;
      const l = side(left, li, true);
      st.o = { ...st.n };
      tr.append(...l, ...r);
      tr.dataset.l = tr.dataset.r = li;
      f.cells[li] = { tr, bar: l[0], tds: [...l, ...r] };
      return tr;
    }
    const l = side(left, li, true);
    const r = side(right, ri, false);
    tr.append(...l, ...r);
    if (left) {
      tr.dataset.l = li;
      f.cells[li] = { tr, bar: l[0], tds: l };
    }
    if (right) {
      tr.dataset.r = ri;
      f.cells[ri] = { tr, bar: r[0], tds: r };
    }
    return tr;
  }

  function gapRow(f, blockIndex, span) {
    const gap = f.blocks[blockIndex];
    const next = f.blocks[blockIndex + 1];
    const hasBefore = blockIndex > 0;
    const box = h('div', { class: 'gap-in' });
    const button = (label, mode) =>
      h('button', { type: 'button', dataset: { gap: gap.from }, onclick: () => expandGap(f, gap, mode) }, label);
    if (gap.to === Infinity) box.append(button('Show the lines below', 'probe'));
    else {
      const size = gap.to - gap.from + 1;
      if (size <= SMALL_GAP) box.append(button(`Show ${plural(size, 'unchanged line')}`, 'all'));
      else {
        box.append(h('span', { class: 'hidden-count' }, `${size} unchanged lines`));
        if (hasBefore) box.append(button(`Show first ${STEP}`, 'first'));
        if (next) box.append(button(`Show last ${STEP}`, 'last'));
        box.append(button('Show all', 'all'));
      }
    }
    if (next && next.section) box.append(h('span', { class: 'section' }, next.section));
    return h('tr', { class: 'gap' }, h('td', { colspan: span }, box));
  }

  async function expandGap(f, gap, mode) {
    try {
      if (!f.lines) f.lines = (await api.file(f.path)).lines;
      banner('load');
    } catch (err) {
      banner('load', `Could not load ${f.path}: ${err.message}`);
      return;
    }
    const at = f.blocks.indexOf(gap);
    if (at < 0) return;
    if (gap.to === Infinity) gap.to = f.lines.length;
    const size = gap.to - gap.from + 1;
    // Not when a comment is being typed there by now.
    const focused = f.tableBox.contains(document.activeElement) && !document.activeElement.matches('textarea');
    let shown = null;
    if (mode === 'probe') mode = size <= SMALL_GAP ? 'all' : null;
    if (mode && size > 0) {
      const from = mode === 'last' ? Math.max(gap.from, gap.to - STEP + 1) : gap.from;
      const to = mode === 'first' ? Math.min(gap.to, gap.from + STEP - 1) : gap.to;
      const rows = [];
      shown = from;
      for (let n = from; n <= to; n++) rows.push({ t: 'ctx', o: n + gap.delta, n, s: f.lines[n - 1] ?? '', past: f.blocks !== f.allBlocks });
      const next = f.blocks[at + 1];
      f.blocks.splice(
        at,
        1,
        { ...gap, to: from - 1 },
        { type: 'rows', rows, section: mode === 'last' && next ? next.section : '' },
        { ...gap, from: to + 1 },
      );
    }
    const whole = f.blocks === f.allBlocks;
    f.blocks = tidyBlocks(f.blocks);
    if (whole) f.allBlocks = f.blocks;
    renderFile(f);
    if (!focused) return;
    // The button is gone, so the keyboard goes on from the first line it showed.
    const next = shown === null ? f.tableBox.querySelector(`[data-gap="${gap.from}"]`) : f.tableBox.querySelector(`.ln[data-i="${f.keys.get(`n${shown}`)}"]`);
    (next || [...f.tableBox.querySelectorAll('.ln')].pop()).focus({ preventScroll: true });
  }

  function renderTable(f) {
    indexFile(f);
    const split = S.view === 'split';
    const span = split ? 4 : 3;
    const col = (cls) => h('col', { class: cls });
    const table = h('table', { class: `diff ${split ? 'split' : 'unified'}`, 'aria-label': `Changes in ${f.path}` },
      h('colgroup', {}, split ? [col('num'), col(''), col('num'), col('')] : [col('num'), col('num'), col('')]),
      h('thead', {}, h('tr', {}, (split ? ['Old line', 'Old code', 'New line', 'New code'] : ['Old line', 'New line', 'Code']).map((name) => h('th', { scope: 'col' }, h('span', { class: 'unseen' }, name))))),
    );
    const last = f.flat[f.flat.length - 1];
    table.style.setProperty('--digits', String(Math.max(last.o || 0, last.n || 0)).length);
    const tbody = h('tbody');
    table.append(tbody);
    f.cells = new Array(f.flat.length);
    const composerAt = S.composer && S.composer.path === f.path ? locate(f, S.composer) : null;

    const inline = (indexes) => {
      const items = [];
      for (const i of indexes) {
        if (i < 0) continue;
        for (const t of f.threadsAt.get(i) || []) items.push(threadEl(t));
        if (composerAt && composerAt[1] === i) items.push(composerEl());
      }
      if (items.length) tbody.append(h('tr', { class: 'trow' }, h('td', { colspan: span }, items)));
    };

    let st = { o: { fresh: true }, n: { fresh: true } };
    let idx = 0;
    f.blocks.forEach((block, bi) => {
      if (block.type === 'gap') {
        tbody.append(gapRow(f, bi, span));
        st = { o: { fresh: true }, n: { fresh: true } };
        return;
      }
      const emph = pairEmphasis(block.rows);
      const rows = block.rows;
      if (!split) {
        for (const row of rows) {
          tbody.append(unifiedRow(f, row, idx, st, emph.get(row)));
          inline([idx]);
          idx++;
        }
        return;
      }
      let i = 0;
      while (i < rows.length) {
        if (rows[i].t === 'ctx') {
          tbody.append(splitRow(f, rows[i], idx, rows[i], idx, st, emph));
          inline([idx]);
          idx++;
          i++;
          continue;
        }
        let d = i;
        while (d < rows.length && rows[d].t === 'del') d++;
        let a = d;
        while (a < rows.length && rows[a].t === 'add') a++;
        const dels = d - i;
        const adds = a - d;
        for (let k = 0; k < Math.max(dels, adds); k++) {
          const li = k < dels ? idx + k : -1;
          const ri = k < adds ? idx + dels + k : -1;
          tbody.append(splitRow(f, li < 0 ? null : rows[i + k], li, ri < 0 ? null : rows[d + k], ri, st, emph));
          inline([li, ri]);
        }
        idx += dels + adds;
        i = a;
      }
    });

    for (const t of fileThreads(f)) {
      if (!t._loc || t.resolved) continue;
      for (let i = t._loc[0]; i <= t._loc[1]; i++) f.cells[i].bar.classList.add('marked');
    }
    if (composerAt) paintSelection(f, composerAt[0], composerAt[1]);
    return table;
  }

  function paintSelection(f, a, b) {
    for (const td of f.tableBox.querySelectorAll('td.sel')) td.classList.remove('sel');
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      for (const td of f.cells[i].tds) td.classList.add('sel');
    }
  }

  function fileMessage(f) {
    if (S.scope === 'since' && f.since === 'same') return 'Not changed since your last review.';
    if (f.binary) return 'Binary file. Its content is not shown.';
    if (f.tooLarge) return 'This new file is larger than 1 MB and is not shown.';
    if (f.hunks.length > 0) return '';
    if (f.status === 'renamed') return f.mode ? `Renamed, and the file mode changed: ${f.mode}.` : 'Renamed without changes.';
    if (f.mode && f.status === 'modified') return `Only the file mode changed: ${f.mode}.`;
    return f.status === 'deleted' ? 'An empty file was deleted.' : 'Empty file.';
  }

  /** The text box in use gets the keyboard back when its file is drawn again, as when hidden lines arrive while someone types. */
  function keepTyping(f) {
    const area = document.activeElement;
    if (!area || !area.matches('textarea') || !f.el.contains(area)) return () => {};
    const { selectionStart, selectionEnd } = area;
    const [thread, comment] = [area.closest('.thread'), area.closest('.comment')];
    const selector = area.closest('.composer')
      ? '.composer textarea'
      : comment
      ? `[data-comment="${comment.dataset.comment}"] .edit`
      : `[data-thread="${thread.dataset.thread}"] .reply`;
    return () => {
      const again = f.el.querySelector(selector);
      if (!again || again === document.activeElement) return;
      again.focus({ preventScroll: true });
      again.setSelectionRange(selectionStart, selectionEnd);
    };
  }

  function renderFile(f) {
    f.dirty = true;
    if (S.collapsed.has(f.path) || !f.near) return;
    const goOn = keepTyping(f);
    f.dirty = false;
    f.rendered = true;
    const message = fileMessage(f);
    f.tableBox.replaceChildren();
    if (message) {
      indexFile(f);
      f.tableBox.append(h('p', { class: 'file-msg' }, message));
    } else f.tableBox.append(renderTable(f));
    f.tableBox.style.minHeight = '';
    const loose = f.loose.map(threadEl);
    if (S.composer && S.composer.path === f.path && !locate(f, S.composer)) loose.push(composerEl());
    f.looseBox.replaceChildren(...loose);
    goOn();
    queueFind();
  }

  function renderStat(f) {
    const { additions, deletions } = S.scope === 'since' && f.since ? (f.since === 'whole' ? f : f.since) : f;
    f.stat.replaceChildren(
      ...[additions ? h('span', { class: 'a' }, `+${additions}`) : '', deletions ? h('span', { class: 'd' }, `−${deletions}`) : ''],
    );
  }

  function fileHead(f) {
    f.stat = h('span', { class: 'stat' });
    renderStat(f);
    const slash = f.path.lastIndexOf('/');
    const path = h('h2', { class: 'path', title: f.path },
      h('bdi', {},
        f.oldPath ? h('span', { class: 'from' }, `${f.oldPath} → `) : null,
        h('span', { class: 'dirpart' }, f.path.slice(0, slash + 1)),
        h('span', { class: 'base' }, f.path.slice(slash + 1)),
      ),
    );
    const tagText = f.binary ? 'binary' : f.status === 'modified' ? '' : f.status === 'added' ? 'new' : f.status;
    const mode = !f.mode || (f.status !== 'added' && !f.hunks.length && !f.binary) ? '' : { '100644 → 100755': 'now executable', '100755 → 100644': 'no longer executable' }[f.mode] || f.mode;
    f.toggle = h('button', {
      class: 'btn icon toggle',
      type: 'button',
      'aria-label': `Collapse or expand ${f.path}`,
      onclick: () => toggleCollapsed(f),
    }, icon('chevron'));
    f.check = h('input', { type: 'checkbox', 'aria-label': `Viewed ${f.path}`, onchange: (e) => setViewed(f, e.currentTarget.checked) });
    f.threads = h('span', { class: 'bubble', hidden: true });
    // The whole line opens and closes the file, but not its controls, and not a drag that selects the name.
    const onclick = (e) => {
      if (!e.target.closest('button, label') && getSelection().isCollapsed) toggleCollapsed(f);
    };
    return h('header', { class: 'file-head', onclick },
      f.toggle,
      path,
      h('button', {
        class: 'btn icon',
        type: 'button',
        'aria-label': `Locate ${f.path} in the file list`,
        title: 'Locate in the file list',
        onclick: () => reveal(f),
      }, icon('tree')),
      f.stat,
      f.threads,
      tagText ? h('span', { class: 'tag' }, tagText) : null,
      mode ? h('span', { class: 'tag' }, mode) : null,
      f.heavy ? h('span', { class: 'tag' }, 'large diff') : null,
      h('span', { class: 'grow' }),
      h('button', {
        class: 'btn icon on-file',
        type: 'button',
        'aria-label': `Comment on the whole file ${f.path}`,
        title: 'Comment on the whole file',
        onclick: () => commentOnFile(f),
      }, icon('comment')),
      h('label', { class: 'viewed' }, f.check, 'Viewed'),
    );
  }

  function syncFile(f) {
    const collapsed = S.collapsed.has(f.path);
    f.el.classList.toggle('collapsed', collapsed);
    f.el.classList.toggle('current', S.current === f);
    f.toggle.setAttribute('aria-expanded', String(!collapsed));
    f.check.checked = S.viewed.has(f.path);
    renderThreadCount(f);
    if (!collapsed && f.near && (f.dirty || !f.rendered)) renderFile(f);
  }

  /** A closed file still shows that it has threads. */
  function renderThreadCount(f) {
    const count = fileThreads(f).length;
    f.threads.hidden = !count;
    f.threads.title = plural(count, 'thread');
    f.threads.replaceChildren(icon('comment'), String(count), h('span', { class: 'unseen' }, count === 1 ? ' thread' : ' threads'));
  }

  function toggleCollapsed(f) {
    if (find.opened === f) find.opened = null; // from here on it is as the reviewer wants it
    if (S.collapsed.has(f.path)) S.collapsed.delete(f.path);
    else S.collapsed.add(f.path);
    syncFile(f);
    keepInView(f);
  }

  function setViewed(f, value) {
    if (value) {
      S.viewed.add(f.path);
      S.collapsed.add(f.path);
    } else {
      S.viewed.delete(f.path);
      S.collapsed.delete(f.path);
    }
    syncFile(f);
    keepInView(f);
    renderSide();
    updateTop();
    save();
  }

  // Collapsing a file the reader is deep inside would otherwise leave them further down the page.
  function keepInView(f) {
    if (main.scrollTop > f.el.offsetTop) main.scrollTop = f.el.offsetTop;
  }

  function commentOnFile(f) {
    if (S.collapsed.has(f.path)) {
      S.collapsed.delete(f.path);
      syncFile(f);
    }
    f.near = true;
    openComposer(f, null, null);
  }

  // --- Main column ----------------------------------------------------------------------------

  let notesBox;
  let roundBox;
  let observer;

  /** What came back from the last review: how much is still open, and a way to go through it. */
  function renderRound() {
    const back = S.threads.filter(carried);
    if (!back.length && !S.since) return roundBox.replaceChildren();
    const open = back.filter((t) => !t.resolved);
    const replied = open.filter(answered).length;
    const text = !back.length
      ? ''
      : !open.length
      ? 'Every thread is resolved.'
      : `${plural(open.length, 'open thread')}, ${replied === open.length ? 'answered' : replied ? `${replied} answered` : 'not answered'} by the agent.`;
    const focused = roundBox.contains(document.activeElement) ? document.activeElement.dataset.scope : null;
    const news = S.since ? S.files.filter((f) => f.since !== 'same').length : 0;
    const scope = (name, label) =>
      h('button', { type: 'button', dataset: { scope: name }, 'aria-pressed': String(S.scope === name), onclick: () => setScope(name) }, label);
    roundBox.replaceChildren(
      h('section', { class: 'note-block round' },
        h('h2', {}, 'From your last review'),
        S.since
          ? h('p', {},
              news ? `${news} of ${plural(S.files.length, 'file')} changed since.` : 'No file changed since.',
              S.since.gone.length ? ` No longer in the diff: ${S.since.gone.join(', ')}.` : '',
            )
          : null,
        news ? h('div', { class: 'seg', role: 'group', 'aria-label': 'Changes shown' }, scope('all', 'All changes'), scope('since', 'Since last review')) : null,
        text ? h('p', {}, text) : null,
        open.length
          ? h('button', { class: 'btn', type: 'button', onclick: () => goThread(sortedThreads().find((t) => carried(t) && !t.resolved)) }, 'Go to the first open thread')
          : null,
      ),
    );
    if (focused) roundBox.querySelector(`[data-scope="${focused}"]`)?.focus({ preventScroll: true });
  }

  /** Shows the whole change, or only what is different from what the last review was about. */
  function setScope(scope) {
    if (S.scope === scope || !S.since) return;
    S.scope = scope;
    S.lastAnchor = null;
    const reading = main.scrollTop > (S.files[0].el.parentElement.offsetTop || 0);
    for (const f of S.files) {
      // An open thread or a comment being written keeps its file in sight, also when the answer is that nothing had to change.
      const busy = fileThreads(f).some((t) => !t.resolved) || (S.composer && S.composer.path === f.path);
      f.hidden = scope === 'since' && f.since === 'same' && !busy;
      f.el.hidden = f.hidden;
      if (scope === 'all') f.blocks = f.allBlocks;
      else if (f.since === 'same') f.blocks = [];
      else if (f.since !== 'whole') f.blocks = f.sinceBlocks;
      f.dirty = true;
      renderStat(f);
      indexFile(f);
      syncFile(f);
    }
    const next = shownFiles().find((f) => f.idx >= S.current.idx) || shownFiles().at(-1);
    if (reading) go(next);
    else setCurrent(next);
    renderRound();
    renderSide();
    queueFind();
  }

  function renderNotes() {
    const general = S.threads.filter((t) => !t.path);
    notesBox.replaceChildren();
    if (S.agentSummary) {
      notesBox.append(h('section', { class: 'note-block' }, h('h2', {}, 'From the agent'), richText(S.agentSummary)));
    }
    if (general.length) {
      notesBox.append(
        h('section', { class: 'note-block' }, h('h2', {}, 'Notes that are not tied to a file in this diff'), general.map(threadEl)),
      );
    }
  }

  function renderMain() {
    notesBox = h('div');
    roundBox = h('div');
    const list = h('div');
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const f = S.files[Number(entry.target.dataset.idx)];
          if (entry.isIntersecting && !f.near) {
            f.near = true;
            syncFile(f);
          }
        }
      },
      { root: main, rootMargin: '1200px 0px' },
    );
    // Files the window shows first are drawn at once. Waiting for the observer would move the ones below them.
    let room = window.innerHeight + 1200;
    for (const f of S.files) {
      f.near = room > 0;
      room -= 44 + (S.collapsed.has(f.path) ? 0 : Math.min(f.rowCount, 400) * LINE);
      f.looseBox = h('div', { class: 'file-threads' });
      f.tableBox = h('div');
      // Reserve roughly the table's height so the scrollbar is honest before the rows exist.
      f.tableBox.style.minHeight = `${Math.min(f.rowCount, 400) * LINE}px`;
      f.el = h('section', { class: 'file', id: `file-${f.idx}`, dataset: { idx: f.idx, path: f.path } },
        fileHead(f),
        h('div', { class: 'file-body' }, f.looseBox, f.tableBox),
      );
      list.append(f.el);
      syncFile(f);
      observer.observe(f.el);
    }
    main.replaceChildren(h('h1', { class: 'unseen' }, `Changes in ${S.model.repo}`), roundBox, notesBox, list);
    renderRound();
    renderNotes();
  }

  /** One line above the diff for each thing that went wrong, until it works again. */
  function banner(about, message = '') {
    const box = $('banner');
    const before = [...box.children].find((el) => el.dataset.about === about);
    if (before && before.textContent === message) return;
    if (before) before.remove();
    if (message) box.append(h('p', { class: 'banner', role: 'alert', dataset: { about } }, message));
  }

  function setCurrent(f) {
    if (S.current === f) return;
    const before = S.current;
    S.current = f;
    if (before) before.el.classList.remove('current');
    if (f) f.el.classList.add('current');
    for (const leaf of $('panel').querySelectorAll('.leaf')) {
      if (f && Number(leaf.dataset.idx) === f.idx) leaf.setAttribute('aria-current', 'true');
      else leaf.removeAttribute('aria-current');
    }
  }

  // A short file near the end cannot reach the top of the window. It stays the current one until the reader scrolls.
  let jumpedTo = -1;
  function go(f) {
    main.scrollTop = f.el.offsetTop;
    jumpedTo = main.scrollTop;
    setCurrent(f);
  }

  let spyQueued = false;
  main.addEventListener('scroll', () => {
    if (spyQueued || !S.files.length || !main.contains(S.files[0].el)) return;
    spyQueued = true;
    requestAnimationFrame(() => {
      spyQueued = false;
      if (main.scrollTop === jumpedTo) return;
      jumpedTo = -1;
      const y = main.scrollTop + 8;
      const files = shownFiles(); // the hidden ones have no place
      let lo = 0;
      let hi = files.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (files[mid].el.offsetTop <= y) lo = mid;
        else hi = mid - 1;
      }
      setCurrent(files[lo]);
    });
  });

  function sortedThreads() {
    const order = (t) => (t.path ? S.byPath.get(t.path).idx : -1);
    return [...S.threads].sort((a, b) => order(a) - order(b) || (a._loc ? a._loc[1] : -1) - (b._loc ? b._loc[1] : -1));
  }

  function goThread(t) {
    if (listOpen()) setList(false);
    const f = t.path ? S.byPath.get(t.path) : null;
    if (f) {
      if (f.hidden) setScope('all');
      S.collapsed.delete(f.path);
      f.near = true;
      syncFile(f);
      setCurrent(f);
    }
    const el = document.querySelector(`[data-thread="${t.id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    jumpedTo = main.scrollTop;
    el.focus({ preventScroll: true });
  }

  // --- Line selection -------------------------------------------------------------------------

  let drag = null;

  function rowIndexFrom(target, preferLeft) {
    const tr = target.closest('tr.row');
    if (!tr) return -1;
    if (tr.dataset.i !== undefined) return Number(tr.dataset.i);
    const first = preferLeft ? tr.dataset.l : tr.dataset.r;
    const second = preferLeft ? tr.dataset.r : tr.dataset.l;
    return first !== undefined ? Number(first) : second !== undefined ? Number(second) : -1;
  }
  function fileOf(target) {
    const section = target.closest('.file');
    return section ? S.files[Number(section.dataset.idx)] : null;
  }
  function commentOnRows(f, a, b) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const rows = f.flat.slice(lo, hi + 1).filter((row) => row.t !== 'del' || !row.past);
    S.lastAnchor = { path: f.path, key: rowKey(f.flat[hi]) };
    if (rows.length > 1) setPref('ranges', 'known');
    openComposer(f, anchorOf(rows[0]), anchorOf(rows[rows.length - 1]));
  }

  main.addEventListener('mousedown', (e) => {
    const button = e.target.closest('.ln');
    if (!button || e.button !== 0) return;
    const f = fileOf(button);
    const idx = Number(button.dataset.i);
    e.preventDefault();
    // By its line, because hidden lines can have been opened above it since.
    const anchor = e.shiftKey && S.lastAnchor && S.lastAnchor.path === f.path ? f.keys.get(S.lastAnchor.key) : undefined;
    if (anchor !== undefined) {
      commentOnRows(f, anchor, idx);
      return;
    }
    drag = { f, from: idx, to: idx, left: f.flat[idx].t === 'del' };
    paintSelection(f, idx, idx);
  });
  main.addEventListener('mouseover', (e) => {
    if (!drag || fileOf(e.target) !== drag.f) return;
    const idx = rowIndexFrom(e.target, drag.left);
    if (idx < 0 || idx === drag.to) return;
    drag.to = idx;
    paintSelection(drag.f, drag.from, drag.to);
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    const { f, from, to } = drag;
    drag = null;
    commentOnRows(f, from, to);
  });
  // Keyboard activation of a line number arrives as a click without a mouse press.
  main.addEventListener('click', (e) => {
    const button = e.target.closest('.ln');
    if (!button || e.detail !== 0) return;
    const idx = Number(button.dataset.i);
    commentOnRows(fileOf(button), idx, idx);
  });

  // --- Sidebar and top bar --------------------------------------------------------------------

  const STATUS_LETTER = { added: 'A', deleted: 'D', renamed: 'R', modified: 'M' };

  /** Below 900px the file list lies over the diff and this button opens it. */
  const listOverDiff = () => $('side-toggle').offsetParent !== null;
  const listOpen = () => listOverDiff() && $('app').classList.contains('side-open');
  function setList(open) {
    $('app').classList.toggle('side-open', open);
    $('side-toggle').setAttribute('aria-expanded', String(open));
  }

  function leaf(f, label) {
    const count = fileThreads(f).length;
    const viewed = S.viewed.has(f.path);
    return h('li', {},
      h('button', {
        class: `leaf${viewed ? ' viewed' : ''}`,
        type: 'button',
        title: f.path,
        dataset: { idx: f.idx, key: f.path },
        'aria-current': S.current === f ? 'true' : null,
        onclick: () => {
          go(f);
          if (!listOpen()) return;
          setList(false);
          main.focus({ preventScroll: true });
        },
      },
        h('span', { class: `st ${f.status}`, title: f.status, 'aria-hidden': 'true' }, STATUS_LETTER[f.status]),
        h('span', { class: 'name' }, label),
        h('span', { class: 'unseen' }, `, ${f.status}${count ? ', ' : ''}`),
        count ? h('span', { class: 'bubble', title: plural(count, 'thread') }, icon('comment'), String(count)) : null,
        h('span', { class: 'unseen' }, `${count ? (count === 1 ? ' thread' : ' threads') : ''}${viewed ? ', viewed' : ''}`),
        viewed ? h('span', { class: 'check', title: 'Viewed', 'aria-hidden': 'true' }, icon('check')) : null,
      ),
    );
  }

  function treeList(node, prefix) {
    const list = h('ul');
    for (const name of [...node.dirs.keys()].sort()) {
      // A chain of folders with nothing else in them reads better as one row.
      let label = name;
      let child = node.dirs.get(name);
      while (child.files.length === 0 && child.dirs.size === 1) {
        const [only] = child.dirs.keys();
        label += `/${only}`;
        child = child.dirs.get(only);
      }
      const full = `${prefix}${label}/`;
      const open = !S.closedDirs.has(full);
      list.append(
        h('li', {},
          h('button', {
            class: 'dir',
            type: 'button',
            dataset: { key: full },
            'aria-expanded': String(open),
            onclick: () => {
              if (open) S.closedDirs.add(full);
              else S.closedDirs.delete(full);
              renderSide();
            },
          }, icon('chevron'), h('span', { class: 'name' }, label)),
          open ? treeList(child, full) : null,
        ),
      );
    }
    for (const f of node.files) list.append(leaf(f, f.path.slice(f.path.lastIndexOf('/') + 1)));
    return list;
  }

  /** Replaces the list and keeps the keyboard on the same row. */
  function fillPanel(content) {
    const panel = $('panel');
    const key = panel.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const scroll = panel.scrollTop;
    panel.replaceChildren(content);
    panel.scrollTop = scroll;
    panel.tabIndex = panel.querySelector('button') ? -1 : 0;
    if (key == null) return;
    for (const row of panel.querySelectorAll('[data-key]')) if (row.dataset.key === key) row.focus({ preventScroll: true });
  }

  /** Takes the reader to the file's own row in the list: folders opened, filter emptied. */
  function reveal(f) {
    setCurrent(f);
    S.tab = 'files';
    S.filter = '';
    $('filter').value = '';
    for (const dir of S.closedDirs) if (f.path.startsWith(dir)) S.closedDirs.delete(dir);
    if (listOverDiff()) setList(true);
    renderSide();
    const row = $('panel').querySelector(`.leaf[data-idx="${f.idx}"]`);
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
  }

  function setTab(name) {
    S.tab = name;
    $('panel').scrollTop = 0;
    renderSide();
  }

  function renderSide() {
    const panel = $('panel');
    const files = shownFiles();
    $('count-files').textContent = files.length;
    $('count-comments').textContent = S.threads.length || '';
    for (const name of ['files', 'comments']) {
      $(`tab-${name}`).setAttribute('aria-selected', String(S.tab === name));
      $(`tab-${name}`).tabIndex = S.tab === name ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', `tab-${S.tab}`);
    $('filter-wrap').hidden = S.tab !== 'files';

    if (S.tab === 'comments') {
      if (!S.threads.length) {
        fillPanel(h('p', { class: 'empty' }, 'No comments yet. Click a line number in the diff to start one.'));
        return;
      }
      fillPanel(
        h('ul', { class: 'clist' },
          sortedThreads().map((t) => {
            const first = t.comments[0];
            const where = t.path ? `${t.path.slice(t.path.lastIndexOf('/') + 1)}, ${lineLabel(t)}` : 'General';
            const replies = t.comments.length - 1;
            const meta = [where, replies ? plural(replies, 'reply', 'replies') : '', t.resolved ? 'resolved' : carried(t) ? (answered(t) ? 'answered' : 'not answered') : ''];
            return h('li', { class: t.resolved ? 'resolved' : '' },
              h('button', { type: 'button', dataset: { key: t.id }, onclick: () => goThread(t) },
                h('span', { class: 'at' }, meta.filter(Boolean).join(' · ')),
                h('span', { class: 'snippet' }, `${first.author === 'agent' ? 'Agent' : 'You'}: ${first.body}`),
              ),
            );
          }),
        ),
      );
      return;
    }

    const query = S.filter.trim().toLowerCase();
    if (query) {
      const hits = files.filter((f) => f.path.toLowerCase().includes(query));
      fillPanel(
        hits.length
          ? h('ul', { class: 'tree' }, hits.map((f) => leaf(f, f.path)))
          : h('p', { class: 'empty' }, `No changed file matches "${S.filter.trim()}".`),
      );
      return;
    }
    const root = { dirs: new Map(), files: [] };
    for (const f of files) {
      let node = root;
      const parts = f.path.split('/');
      for (const part of parts.slice(0, -1)) {
        if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
        node = node.dirs.get(part);
      }
      node.files.push(f);
    }
    const tree = treeList(root, '');
    tree.className = 'tree';
    fillPanel(tree);
  }

  function updateTop() {
    const total = S.files.length;
    const viewed = S.files.filter((f) => S.viewed.has(f.path)).length;
    $('progress').hidden = false;
    $('progress-text').textContent = `${viewed} of ${total} viewed`;
    const segments = $('segments');
    if (total <= 48) {
      segments.replaceChildren(...S.files.map((f) => h('i', { class: S.viewed.has(f.path) ? 'on' : '' })));
    } else {
      const done = h('i', { class: 'on' });
      const rest = h('i');
      done.style.flexGrow = viewed;
      rest.style.flexGrow = total - viewed;
      segments.replaceChildren(...(viewed ? [done] : []), ...(viewed < total ? [rest] : []));
    }
    const count = S.threads.filter(mine).length;
    $('finish-count').hidden = count === 0;
    $('finish-count').textContent = count;
    $('view-unified').setAttribute('aria-pressed', String(S.view === 'unified'));
    $('view-split').setAttribute('aria-pressed', String(S.view === 'split'));
    nameTheme();
  }

  function nameTheme() {
    $('theme').setAttribute('aria-label', window.DifficodeTheme.current() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  }
  // theme.js listens too, and earlier, so the page already has the new theme here.
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', nameTheme);

  function setView(view) {
    if (S.view === view) return;
    S.view = view;
    setPref('view', view);
    const anchor = S.current;
    const offset = anchor ? main.scrollTop - anchor.el.offsetTop : 0;
    for (const f of S.files) {
      f.dirty = true;
      syncFile(f);
    }
    if (anchor) main.scrollTop = anchor.el.offsetTop + Math.max(offset, 0);
    updateTop();
  }

  // --- Search ---------------------------------------------------------------------------------

  // The browser finds only what is drawn, and most of a large diff is not. This looks through the diff itself.
  const MAX_HITS = 10_000;
  const PAINT = 'highlights' in CSS && typeof Highlight === 'function';
  const find = {
    open: false,
    hits: [], // in reading order: { f, i, name, from, to } in a file's name, { f, i, row, from, to } in code, { f, i, t, c } in a comment
    at: -1,
    from: [0, 0], // file and row the reviewer was at: the first match shown is the next one from there
    opened: null, // a closed file that is open only to show a match
    timer: 0,
    queued: false,
    back: null,
  };
  const pattern = () => {
    const text = $('find-input').value;
    return text ? new RegExp(text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'giu') : null;
  };

  const nameOf = (f) => f.el.querySelector('.path');

  function findHits() {
    const re = pattern();
    const hits = [];
    if (!re) return hits;
    const inThread = (f, i, t) => {
      for (const c of t.comments) if (c.body.search(re) >= 0) hits.push({ f, i, t, c });
    };
    for (const t of S.threads) if (!t.path) inThread(null, -1, t);
    for (const f of shownFiles()) {
      for (const m of nameOf(f).textContent.matchAll(re)) hits.push({ f, i: -1, name: true, from: m.index, to: m.index + m[0].length });
      f.loose.forEach((t) => inThread(f, -1, t));
      for (let i = 0; i < f.flat.length; i++) {
        const row = f.flat[i];
        for (const m of row.s.matchAll(re)) hits.push({ f, i, row, from: m.index, to: m.index + m[0].length });
        for (const t of f.threadsAt.get(i) || []) inThread(f, i, t);
        if (hits.length >= MAX_HITS) return hits.slice(0, MAX_HITS);
      }
    }
    return hits;
  }

  /** The places of a match in the text of an element, which highlighting may have cut into pieces. */
  function rangesIn(el, spans) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const ranges = spans.map(() => new Range());
    let pos = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const end = pos + node.length;
      spans.forEach(([from, to], k) => {
        if (from >= pos && from < end) ranges[k].setStart(node, from - pos);
        if (to > pos && to <= end) ranges[k].setEnd(node, to - pos);
      });
      pos = end;
    }
    return ranges.filter((r) => !r.collapsed);
  }
  const drawn = (f) => !f || (f.rendered && !f.dirty && !S.collapsed.has(f.path));
  const commentOf = (hit) => document.querySelector(`[data-comment="${hit.c.id}"]`);
  function rangesOf(hit) {
    if (hit.name) return rangesIn(nameOf(hit.f), [[hit.from, hit.to]]);
    if (!drawn(hit.f)) return [];
    if (hit.row) return hit.f.cells[hit.i].tds.filter((td) => td.classList.contains('code')).flatMap((td) => rangesIn(td, [[hit.from, hit.to]]));
    const text = commentOf(hit)?.querySelector('.text');
    return text ? rangesIn(text, [...text.textContent.matchAll(pattern())].map((m) => [m.index, m.index + m[0].length])) : [];
  }

  function paintFind(everything) {
    for (const el of document.querySelectorAll('.found')) el.classList.remove('found');
    const now = find.hits[find.at];
    if (PAINT) {
      if (everything) {
        const all = new Highlight();
        for (const hit of find.hits) for (const range of rangesOf(hit)) all.add(range);
        CSS.highlights.set('find', all);
      }
      const current = new Highlight(...(now ? rangesOf(now) : []));
      current.priority = 1;
      CSS.highlights.set('find-now', current);
    } else if (now && now.name) nameOf(now.f).classList.add('found');
    else if (now && drawn(now.f)) (now.row ? now.f.cells[now.i].tr : commentOf(now))?.classList.add('found');
    const count = find.hits.length;
    const where = !now ? '' : now.name ? `, the name of ${now.f.path}` : now.row ? `, ${now.f.path} line ${now.row.n ?? now.row.o}` : `, in a comment${now.f ? ` on ${now.f.path}` : ''}`;
    $('find-count').replaceChildren(
      ...(!$('find-input').value ? [] : !count ? ['No match'] : [`${find.at + 1} of ${count.toLocaleString('en')}${count === MAX_HITS ? '+' : ''}`, h('span', { class: 'unseen' }, where)]),
    );
    $('find-prev').disabled = $('find-next').disabled = !count;
  }

  /** Closes the file that was open only for a match, unless the reviewer started to write in it. */
  function closeOpened(next) {
    const f = find.opened;
    if (!f || f === next) return;
    find.opened = null;
    if (S.composer && S.composer.path === f.path) return;
    S.collapsed.add(f.path);
    syncFile(f);
  }

  function goHit(at, everything = false) {
    find.at = at;
    const hit = find.hits[at];
    closeOpened(hit && !hit.name ? hit.f : null);
    if (!hit) return paintFind(true);
    const { f, t } = hit;
    if (f) find.from = [f.idx, hit.i];
    // The name can be read while the file stays closed.
    if (f && !hit.name && S.collapsed.has(f.path)) {
      S.collapsed.delete(f.path);
      find.opened = f;
    }
    if (f) {
      // Files above are drawn first. Doing it later would push the match out of the window.
      for (let i = f.idx, room = 1200 + main.clientHeight; i >= 0 && room > 0; i--) {
        S.files[i].near = true;
        syncFile(S.files[i]);
        if (i < f.idx) room -= S.files[i].el.offsetHeight;
      }
      setCurrent(f);
    }
    if (t && t.resolved && !t._open) {
      t._open = true;
      rerender(t.path);
    }
    const el = hit.name ? f.el : hit.row ? f.cells[hit.i].tr : commentOf(hit);
    if (el) el.scrollIntoView({ block: hit.name ? 'start' : 'center' });
    jumpedTo = main.scrollTop;
    paintFind(everything); // a file drawn just now asks for the rest itself
  }

  function runFind() {
    clearTimeout(find.timer);
    find.timer = 0;
    find.hits = findHits();
    const [file, row] = find.from;
    const next = find.hits.findIndex(({ f, i }) => f && (f.idx > file || (f.idx === file && i >= row)));
    goHit(find.hits.length ? Math.max(next, 0) : -1, true);
  }
  function stepFind(delta) {
    if (find.timer) return runFind();
    const count = find.hits.length;
    if (count) goHit((find.at + delta + count) % count);
  }

  /** The page was drawn again or its threads changed. The match stays the same and nothing scrolls. */
  function queueFind() {
    if (!find.open || find.queued) return;
    find.queued = true;
    requestAnimationFrame(() => {
      find.queued = false;
      if (!find.open || find.timer) return;
      const now = find.hits[find.at];
      find.hits = findHits();
      const same = now ? find.hits.findIndex((hit) => (now.c ? hit.c === now.c : hit.f === now.f && hit.row === now.row && hit.name === now.name && hit.from === now.from)) : -1;
      find.at = same >= 0 ? same : Math.min(Math.max(find.at, 0), find.hits.length - 1);
      paintFind(true);
    });
  }

  function openFind() {
    const input = $('find-input');
    const picked = String(window.getSelection()).trim();
    if (!find.open) {
      find.open = true;
      find.back = document.activeElement;
      const f = S.current;
      const top = main.getBoundingClientRect().top + 46;
      const row = f && drawn(f) && f.cells ? f.cells.findIndex((cell) => cell && cell.tr.getBoundingClientRect().top >= top) : 0;
      find.from = [f ? f.idx : 0, Math.max(row, 0)];
      $('find').hidden = false;
    }
    if (picked && !picked.includes('\n') && !input.contains(document.activeElement)) input.value = picked;
    input.focus();
    input.select();
    if (input.value) runFind();
    else paintFind(true);
  }

  function closeFind() {
    if (!find.open) return;
    const now = find.hits[find.at];
    clearTimeout(find.timer);
    Object.assign(find, { open: false, hits: [], at: -1, timer: 0, opened: null });
    paintFind(true);
    $('find').hidden = true;
    // The keyboard goes on from the match, or from where it was.
    const line = now && now.name ? now.f.toggle : now && drawn(now.f) ? (now.row ? now.f.cells[now.i].tds.map((td) => td.querySelector('.ln')).find(Boolean) : commentOf(now)?.closest('.thread')) : null;
    const back = line || (find.back?.isConnected && find.back !== document.body ? find.back : main);
    back.focus({ preventScroll: true });
  }

  $('find-open').addEventListener('click', openFind);
  $('find-close').addEventListener('click', closeFind);
  $('find-prev').addEventListener('click', () => stepFind(-1));
  $('find-next').addEventListener('click', () => stepFind(1));
  $('find-input').addEventListener('input', () => {
    clearTimeout(find.timer);
    find.timer = setTimeout(runFind, 120);
  });
  $('find').addEventListener('keydown', (e) => {
    if (composing(e)) return;
    if (e.key === 'Escape') closeFind();
    else if (e.key === 'Enter' && e.target === $('find-input') && !e.metaKey && !e.ctrlKey) stepFind(e.shiftKey ? -1 : 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // --- Code that changes during the review -----------------------------------------------------

  /** Asks again and again, only while the page is looked at. A slow repository is asked less often. */
  function watchCode() {
    if (!api.changed) return;
    let timer = 0;
    let running = false;
    const ask = async () => {
      clearTimeout(timer);
      if (running || document.hidden || S.phase !== 'review') return;
      running = true;
      const before = performance.now();
      const known = saves;
      const now = await api.changed().catch(() => null); // when difficode is gone, saving says so
      running = false;
      // During a save of this tab, its answer can be older than what this tab knows.
      if (now && now.revision !== S.revision && (known !== saves || saves % 2)) now.revision = S.revision;
      if (now && S.phase === 'review') showChanged(now);
      timer = setTimeout(ask, Math.max(4000, 10 * (performance.now() - before)));
    };
    document.addEventListener('visibilitychange', ask);
    window.addEventListener('focus', ask);
    timer = setTimeout(ask, 4000);
  }

  let changedKey = '';
  function showChanged({ files, empty, hash, revision }) {
    const newer = hash !== S.model.hash; // another tab went on to newer code
    const older = newer || revision !== S.revision; // or with the comments
    const key = JSON.stringify([files, empty, newer, older]);
    S.changed = newer || files.length > 0;
    if (key === changedKey) return;
    changedKey = key;
    const box = $('code-changed');
    if (!S.changed && !older) return box.replaceChildren();
    const names = files.slice(0, 2).map((p) => p.slice(p.lastIndexOf('/') + 1)).join(', ');
    const text = h('p', {},
      h('b', {}, S.changed ? 'The code has changed' : 'The review has changed'),
      !S.changed ? '. It went on in another tab. Go on there, or load it here.' : newer ? '. Newer code was loaded in another tab. Go on there, or load it here.' : empty ? '. Nothing is left to review.' : `: ${names}${files.length > 2 ? ` and ${files.length - 2} more` : ''}.`,
    );
    const load = async (e) => {
      const button = e.currentTarget;
      const unsaved = unfinishedCount();
      if (unsaved && !button.dataset.sure) {
        button.dataset.sure = '1';
        button.textContent = 'Load anyway';
        text.replaceChildren(`${plural(unsaved, 'comment box has', 'comment boxes have')} text you have not added. Loading drops it.`);
        return;
      }
      if (older) {
        if (!S.unsaved || button.dataset.sure) return reload();
        button.dataset.sure = '1';
        button.textContent = 'Load anyway';
        text.replaceChildren('Your last changes in this tab are not saved. Loading drops them.');
        return;
      }
      button.disabled = true;
      $('app').inert = true; // what is written now would not come along
      try {
        S.unsaved = true;
        await saveNow();
        if (S.saveFailed) throw new Error('your last changes could not be saved.');
        await api.refresh();
        reload();
      } catch (err) {
        $('app').inert = false;
        button.disabled = false;
        button.focus();
        text.replaceChildren(`The new code could not be loaded: ${err.message}`);
      }
    };
    box.replaceChildren(
      text,
      h('div', { class: 'row-actions' },
        empty && !older ? null : h('button', { class: 'btn ink', type: 'button', onclick: load }, S.changed ? 'Load new code' : 'Load the review'),
        h('button', { class: 'btn quiet', type: 'button', onclick: () => box.replaceChildren() }, 'Later'),
      ),
    );
  }

  // --- Finishing ------------------------------------------------------------------------------

  const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const finishDialog = $('finish-dialog');

  function unfinishedCount() {
    let count = S.composer && S.composer.text.trim() ? 1 : 0;
    for (const t of S.threads) {
      if ((t._reply || '').trim()) count++;
      for (const c of t.comments) if (c._edit !== undefined && c._edit.trim() !== c.body) count++;
    }
    return count;
  }

  const chosenVerdict = () => finishDialog.querySelector('input[name="verdict"]:checked')?.value;

  /** What is about to be sent, and what would get lost with it. */
  function renderRecap() {
    const total = S.files.length;
    const viewed = S.files.filter((f) => S.viewed.has(f.path)).length;
    const sent = S.threads.filter(mine);
    const recap = $('recap');
    const warn = (text) => recap.append(' ', h('span', { class: 'warn' }, text));
    recap.replaceChildren(`${plural(sent.length, 'thread')} with your comments. ${viewed} of ${total} files viewed.`);
    if (viewed < total) warn(`${plural(total - viewed, 'file is', 'files are')} not marked as viewed.`);
    const unsaved = unfinishedCount();
    if (unsaved) warn(`${plural(unsaved, 'comment box still has', 'comment boxes still have')} unsaved text, which will not be sent.`);
    const open = sent.filter((t) => !t.resolved).length;
    if (S.changed) warn('The code has changed since you opened this page.');
    if (open && chosenVerdict() === 'approve') recap.append(` ${plural(open, 'open thread does', 'open threads do')} not block the approval. ${open === 1 ? 'It closes' : 'They close'} when your agent runs difficode clean, after the commit or merge.`);
  }

  function openFinish() {
    if (S.phase !== 'review' || !S.model || finishDialog.open) return;
    // Only a suggestion: with the next comment it can be another one.
    const verdict = S.verdict || (S.threads.some((t) => !t.resolved && mine(t)) ? 'changes' : 'approve');
    $('summary').value = S.summary;
    for (const radio of finishDialog.querySelectorAll('input[name="verdict"]')) radio.checked = radio.value === verdict;
    renderRecap();
    $('finish-error').hidden = true;
    finishDialog.showModal();
    autosize($('summary'));
  }

  async function submitReview() {
    const button = $('submit');
    if (button.disabled || S.phase !== 'review') return; // two presses of the keyboard come faster than an answer
    button.disabled = true;
    $('finish-error').hidden = true;
    try {
      const verdict = chosenVerdict();
      clearTimeout(saveTimer);
      await saving;
      const state = await api.submit({ ...payload(verdict), guessed: !S.verdict });
      S.revision = state.revision;
      S.unsaved = false;
      S.saveFailed = false;
      banner('save');
      banner('send');
      S.guessed = !S.verdict;
      S.verdict = verdict;
      finishDialog.close();
      enterOutbox(state);
    } catch (err) {
      if (S.unsaved) save(); // the one that was waiting made way for this
      $('finish-error').hidden = false;
      $('finish-error').textContent = err.offline
        ? 'difficode is not running any more, so the review cannot be sent. Keep this tab open, start difficode again and open its new link. Then submit here again.'
        : err.message;
    } finally {
      button.disabled = false;
    }
  }

  const setTitle = (state) => (document.title = [state, S.model.repo, 'difficode'].filter(Boolean).join(' · '));

  let ticker = 0;
  let deadline = 0;
  let fuse = null;

  /** The review as the agent gets it: open threads first, every comment in full. */
  function outboxReview() {
    const total = S.files.length;
    const viewed = S.files.filter((f) => S.viewed.has(f.path)).length;
    const sent = S.threads.filter(mine).sort((a, b) => Boolean(a.resolved) - Boolean(b.resolved));
    const resolved = sent.filter((t) => t.resolved).length;
    const unanswered = S.threads.length - sent.length;
    $('outbox-verdict').textContent = SENT_LABEL[S.verdict] || SENT_LABEL.comment;
    $('outbox-facts').textContent = [
      sent.length > resolved || !sent.length ? plural(sent.length - resolved, 'open thread') : '',
      resolved ? `${resolved} resolved` : '',
      `${viewed} of ${plural(total, 'file')} viewed`,
      unanswered ? `${plural(unanswered, 'agent note')} without a reply` : '',
    ].filter(Boolean).join(' · ');
    $('outbox-summary').replaceChildren(...(S.summary.trim() ? [richText(S.summary.trim())] : []));
    $('outbox-list').replaceChildren(
      ...sent.map((t) => {
        const cut = t.path ? t.path.lastIndexOf('/') + 1 : 0;
        return h('li', {},
          h('p', { class: 'at' },
            t.path ? [t.path.slice(0, cut), h('b', {}, t.path.slice(cut)), ` ${lineLabel(t)}`] : 'General',
            t.resolved ? h('span', { class: 'tag' }, 'Resolved') : null,
          ),
          ...t.comments.map((c) =>
            h('div', { class: `said ${c.author}` }, h('span', { class: 'who' }, c.author === 'agent' ? 'Agent' : 'You'), richText(c.body)),
          ),
        );
      }),
    );
    const copy = $('outbox-copy');
    copy.hidden = !S.markdown;
    copy.textContent = 'Copy Markdown';
  }

  function outboxActions(...buttons) {
    $('outbox-actions').replaceChildren(...buttons.filter(Boolean));
  }

  function enterOutbox(state) {
    S.phase = 'submitted';
    S.markdown = state.markdown || '';
    $('app').inert = true;
    $('outbox').hidden = false;
    setTitle('Review submitted');
    $('outbox-title').textContent = 'Review submitted';
    outboxReview();
    // Read once with the button. As a live region the countdown would be read out all the time.
    $('outbox-lead').setAttribute('aria-live', 'off');
    const undoButton = h('button', { class: 'btn primary', type: 'button', 'aria-describedby': 'outbox-lead', onclick: undo }, 'Undo');
    // It gets the focus while the Enter that submitted can still be held down.
    undoButton.addEventListener('keydown', (e) => e.repeat && e.preventDefault());
    outboxActions(
      undoButton,
      // The demo is a page of the website, so it stays open.
      h('button', { class: 'btn', type: 'button', onclick: sendNow }, api.demo ? 'Send now' : 'Send now and close tab'),
      h('span', { class: 'hint' }, h('kbd', {}, MOD), ' ', h('kbd', {}, 'Z'), ' undoes'),
    );
    deadline = performance.now() + state.msLeft;
    $('fuse').hidden = false;
    fuse = $('fuse').animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], {
      duration: Math.max(state.msLeft, 1),
      fill: 'forwards',
    });
    const tick = () => {
      const left = deadline - performance.now();
      if (left <= 0) {
        clearInterval(ticker);
        confirmSent(0);
        return;
      }
      $('outbox-lead').replaceChildren('Sending to the agent in ', h('b', {}, `${Math.ceil(left / 1000)} s`), '. Undo to keep editing.');
    };
    clearInterval(ticker);
    ticker = setInterval(tick, 200);
    tick();
    setTimeout(() => undoButton.focus()); // Safari refuses it while the dialog is still closing
  }

  function leaveOutbox(message) {
    clearInterval(ticker);
    if (fuse) fuse.cancel();
    S.phase = 'review';
    setTitle();
    $('outbox').hidden = true;
    $('app').inert = false;
    if (S.guessed) S.verdict = null;
    S.guessed = false;
    banner('send', message);
    $('finish').focus();
  }

  async function undo() {
    if (S.phase !== 'submitted') return;
    try {
      await api.undo();
      leaveOutbox();
    } catch (err) {
      if (err.offline) return showSent(false);
      confirmSent(0);
    }
  }

  /** Sends without the wait and closes the tab. After the countdown the tab stays, as nobody asked to close it. */
  async function sendNow() {
    if (S.phase !== 'submitted') return;
    clearInterval(ticker);
    try {
      const state = await api.send();
      if (state.phase === 'sent') {
        showSent(true);
        if (!api.demo) closeTab();
      } else leaveOutbox(state.error || 'The review was not sent.');
    } catch (err) {
      if (err.offline) showSent(false);
      else leaveOutbox(err.message);
    }
  }

  /** Browsers refuse this when the tab has been used for other pages before. */
  function closeTab() {
    window.close();
    setTimeout(() => {
      $('outbox-lead').textContent = "It is in your agent's terminal. Your browser kept this tab open, so close it yourself.";
      outboxActions();
    }, 300);
  }

  async function confirmSent(attempt) {
    if (S.phase !== 'submitted') return;
    $('outbox-lead').textContent = 'Sending to the agent.';
    try {
      const state = await api.state();
      if (state.phase === 'sent') return showSent(true);
      if (state.phase === 'open') return leaveOutbox(state.error || 'The review was not sent.');
      if (attempt < 20) return setTimeout(() => confirmSent(attempt + 1), 250);
      showSent(false);
    } catch (_) {
      showSent(false);
    }
  }

  /** The same screen: only the status and the buttons change. */
  function showSent(confirmed) {
    clearInterval(ticker);
    S.phase = 'sent';
    $('fuse').hidden = true;
    $('outbox-title').textContent = confirmed ? 'Review sent' : 'Delivery not confirmed';
    setTitle($('outbox-title').textContent);
    $('outbox-title').setAttribute('aria-describedby', 'outbox-lead');
    $('outbox-lead').setAttribute('aria-live', 'polite');
    $('outbox-lead').textContent = api.demo
      ? 'This is the demo with sample data, so nothing left this page.'
      : confirmed
      ? "It is in your agent's terminal. You can close this tab."
      : 'difficode stopped answering before it confirmed the review. Check the terminal where it runs, or copy the review below and paste it to the agent.';
    outboxActions(confirmed && !api.demo ? h('button', { class: 'btn', type: 'button', onclick: closeTab }, 'Close tab') : null);
    $('outbox-title').focus();
  }

  // --- Events ---------------------------------------------------------------------------------

  $('finish').addEventListener('click', openFinish);
  $('outbox-copy').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    try {
      await navigator.clipboard.writeText(S.markdown);
      button.textContent = 'Copied';
    } catch (_) {
      button.textContent = 'Copying is blocked in this browser';
    }
    $('outbox-said').textContent = button.textContent;
    setTimeout(() => {
      button.textContent = 'Copy Markdown';
      $('outbox-said').textContent = '';
    }, 2000);
  });
  $('finish-cancel').addEventListener('click', () => finishDialog.close());
  $('finish-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitReview();
  });
  $('summary').addEventListener('input', (e) => {
    S.summary = e.currentTarget.value;
    autosize(e.currentTarget);
    save();
  });
  finishDialog.addEventListener('change', (e) => {
    if (e.target.name !== 'verdict') return;
    S.verdict = e.target.value;
    renderRecap();
    save();
  });
  finishDialog.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submitReview();
    }
  });
  $('help-open').addEventListener('click', () => $('help-dialog').showModal());
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    // Safari: a press on the backdrop reaches the dialog itself, outside its box.
    $('help-dialog').addEventListener('pointerdown', (e) => {
      const box = e.currentTarget.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) e.currentTarget.close();
    });
  }
  $('view-unified').addEventListener('click', () => setView('unified'));
  $('view-split').addEventListener('click', () => setView('split'));
  $('theme').addEventListener('click', () => {
    window.DifficodeTheme.toggle();
    updateTop();
  });
  $('tab-files').addEventListener('click', () => setTab('files'));
  $('tab-comments').addEventListener('click', () => setTab('comments'));
  $('tabs').addEventListener('keydown', (e) => {
    // With two tabs, an arrow in either direction leads to the other one.
    const name = { Home: 'files', End: 'comments', ArrowLeft: 0, ArrowRight: 0 }[e.key];
    if (name === undefined) return;
    e.preventDefault();
    setTab(name || (S.tab === 'files' ? 'comments' : 'files'));
    $(`tab-${S.tab}`).focus();
  });
  $('filter').addEventListener('input', (e) => {
    S.filter = e.currentTarget.value;
    renderSide();
  });
  $('side-toggle').addEventListener('click', () => setList(!listOpen()));
  main.addEventListener('pointerdown', () => {
    if (listOpen()) setList(false);
  });
  for (const el of document.querySelectorAll('#mod-key, kbd.mod')) el.textContent = MOD;

  function step(list, current, delta) {
    if (!list.length) return null;
    const at = list.indexOf(current);
    return list[Math.min(Math.max(at + delta, 0), list.length - 1)];
  }
  let threadCursor = null;

  document.addEventListener('keydown', (e) => {
    if (composing(e)) return;
    if (S.phase === 'submitted') {
      if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        undo();
      }
      return;
    }
    if (S.phase !== 'review' || !S.model || $('app').inert || document.querySelector('dialog[open]')) return;
    const typing = e.target.closest('input, textarea, select, [contenteditable]');
    // On a Mac, Ctrl+F moves the cursor in a text field.
    if (e.key.toLowerCase() === 'f' && (e.metaKey || (e.ctrlKey && (MOD === 'Ctrl' || !typing))) && !e.shiftKey && !e.altKey) {
      if (document.activeElement === $('find-input')) return; // the second time it is the browser's own search
      e.preventDefault();
      openFind();
      return;
    }
    // The first Escape in a filled search field empties it.
    if (e.key === 'Escape' && listOpen() && !e.target.value) {
      setList(false);
      $('side-toggle').focus();
      return;
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !typing) {
      e.preventDefault();
      openFinish();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    const f = S.current;
    switch (e.key) {
      case 'j':
      case 'k': {
        const next = step(shownFiles(), f, e.key === 'j' ? 1 : -1);
        if (next) go(next);
        break;
      }
      case 'n':
      case 'p': {
        const all = sortedThreads();
        threadCursor = all.includes(threadCursor) ? step(all, threadCursor, e.key === 'n' ? 1 : -1) : all[0];
        if (threadCursor) goThread(threadCursor);
        break;
      }
      case 'v':
        if (f) setViewed(f, !S.viewed.has(f.path));
        break;
      case 'x':
        if (f) toggleCollapsed(f);
        break;
      case 'c':
        if (f) commentOnFile(f);
        break;
      case 'f':
        if (f) reveal(f);
        break;
      case 's':
        setView(S.view === 'split' ? 'unified' : 'split');
        break;
      case 'r':
        setScope(S.scope === 'all' ? 'since' : 'all');
        break;
      case 't':
        window.DifficodeTheme.toggle();
        updateTop();
        break;
      case '/':
        setTab('files');
        if (listOverDiff()) setList(true);
        $('filter').focus();
        break;
      case '?':
        $('help-dialog').showModal();
        break;
      case 'Escape':
        if (find.open) closeFind();
        else if (S.composer && !e.repeat) dropComposer();
        return;
      default:
        return;
    }
    e.preventDefault();
  });

  // --- Start ----------------------------------------------------------------------------------

  function fatal(title, text) {
    main.replaceChildren(h('div', { class: 'state' }, h('h1', {}, title), h('p', {}, text)));
    $('app').classList.remove('loading');
  }

  /** The typefaces come from this machine, so the page waits for them a moment instead of changing its text later. */
  const typefaces = Promise.race([
    Promise.all(['14px "Google Sans Flex"', '14px "JetBrains Mono"'].map((font) => document.fonts.load(font))).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 300)),
  ]);

  async function start() {
    let data;
    try {
      [data] = await Promise.all([api.load(), typefaces]);
    } catch (err) {
      if (err.status === 401) {
        fatal('Open the link from your terminal', 'This tab has no access to the review. difficode prints a link when it starts: open that one.');
      } else if (err.offline) {
        fatal('difficode is not running', 'Start it again in your terminal and open the new link. Comments you saved come back when the diff is the same.');
      } else fatal('The diff could not be loaded', err.message);
      return;
    }

    S.model = data.model;
    S.revision = data.revision;
    S.agentSummary = data.agentSummary || '';
    S.since = data.since || null;
    S.files = data.model.files;
    S.files.forEach((f, idx) => {
      f.idx = idx;
      f.lang = HL.languageOf(f.path);
      f.allBlocks = buildBlocks(f.hunks, !f.binary && f.status !== 'added' && f.status !== 'deleted' && f.hunks.length > 0);
      f.blocks = f.allBlocks;
      if (S.since) {
        f.since = S.since.files[f.path];
        if (f.since.hunks) {
          for (const hunk of f.since.hunks) for (const row of hunk.rows) row.past = true;
          f.sinceBlocks = buildBlocks(f.since.hunks, true);
        }
      }
      f.rowCount = f.hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0);
      f.heavy = f.rowCount > HEAVY_ROWS;
      f.near = false;
      S.byPath.set(f.path, f);
      indexFile(f);
      if (f.heavy) S.collapsed.add(f.path);
    });
    const draft = data.draft || {};
    S.threads = draft.threads || [];
    S.summary = draft.summary || '';
    S.verdict = draft.verdict || null;
    for (const path of draft.viewed || []) {
      S.viewed.add(path);
      S.collapsed.add(path);
    }
    // A thread the agent still owes something on must not hide in a closed file.
    for (const t of S.threads) if (carried(t) && !t.resolved && t.path) S.collapsed.delete(t.path);

    const model = data.model;
    setTitle();
    $('where').replaceChildren(
      h('b', {}, model.repo),
      h('span', { class: 'unseen' }, ' on '),
      h('span', { class: 'branch' }, icon('branch'), h('span', {}, model.branch)),
      h('span', { class: 'unseen' }, ', '),
      h('span', { class: 'compare' }, model.compare.from, h('span', { class: 'unseen' }, ' to '), icon('arrow'), h('span', {}, model.compare.to)),
    );
    $('where').title = `${model.repo} on ${model.branch}, ${model.compare.from} → ${model.compare.to}`;
    $('finish').disabled = false;
    renderMain();
    setCurrent(S.files.find((f) => !S.viewed.has(f.path)) || S.files[0]);
    renderSide();
    updateTop();
    if (S.current && S.current.idx > 0) go(S.current);
    $('app').classList.remove('loading');

    watchCode();
    if (data.phase !== 'open') {
      S.guessed = !S.verdict;
      S.verdict = data.verdict;
    }
    if (data.phase === 'submitted') enterOutbox(data);
    else if (data.phase === 'sent') {
      S.markdown = data.markdown || '';
      $('app').inert = true;
      $('outbox').hidden = false;
      outboxReview();
      showSent(true);
    }
  }

  start();
})();

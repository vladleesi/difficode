// Parses `git diff` unified output. Pure: no I/O, so it is tested on fixed strings.

// The text after the second @@ is a line of the file and can hold any character. Without the last flag, `.` stops at
// some of them, and the whole hunk would be missing.
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/s;
const KINDS = { 100755: 'executable', 120000: 'symlink', 160000: 'submodule' };

/**
 * @returns {Array<object>} one entry per file: path, oldPath (renames only), status
 * ('added' | 'deleted' | 'modified' | 'renamed'), binary, blob (git's id of the new content), mode, additions,
 * deletions and hunks. `kind` is what an added or deleted file is: 'file' | 'executable' | 'symlink' | 'submodule'.
 * A row is { t: 'ctx' | 'add' | 'del', o?: oldLine, n?: newLine, s: text, noEol?: true }.
 * Hunk starts are normalised to the first line the hunk covers, also when a side is empty.
 */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let remOld = 0;
  let remNew = 0;
  let o = 0;
  let n = 0;

  for (const line of text.split('\n')) {
    if (hunk && (remOld > 0 || remNew > 0)) {
      const c = line[0];
      if (c === '+') {
        hunk.rows.push({ t: 'add', n: n++, s: line.slice(1) });
        remNew--;
        file.additions++;
        continue;
      }
      if (c === '-') {
        hunk.rows.push({ t: 'del', o: o++, s: line.slice(1) });
        remOld--;
        file.deletions++;
        continue;
      }
      // Some tools trim the single space of an empty context line.
      if (c === ' ' || line === '') {
        hunk.rows.push({ t: 'ctx', o: o++, n: n++, s: line.slice(1) });
        remOld--;
        remNew--;
        continue;
      }
      if (c === '\\') {
        markNoEol(hunk);
        continue;
      }
      remOld = 0;
      remNew = 0;
    }
    if (hunk && line[0] === '\\') {
      markNoEol(hunk);
      continue;
    }
    if (line.startsWith('diff --git ')) {
      file = newFile(line.slice('diff --git '.length));
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;

    const m = HUNK.exec(line);
    if (m) {
      const oldLines = m[2] === undefined ? 1 : Number(m[2]);
      const newLines = m[4] === undefined ? 1 : Number(m[4]);
      // With an empty side git names the line before the hunk.
      const oldStart = Number(m[1]) + (oldLines === 0 ? 1 : 0);
      const newStart = Number(m[3]) + (newLines === 0 ? 1 : 0);
      hunk = { oldStart, oldLines, newStart, newLines, section: m[5], rows: [] };
      file.hunks.push(hunk);
      remOld = oldLines;
      remNew = newLines;
      o = oldStart;
      n = newStart;
      continue;
    }
    if (hunk) continue;
    readHeader(file, line);
  }

  for (const f of files) {
    if (f.status !== 'renamed') delete f.oldPath;
    if (f._oldMode && f._newMode && f._oldMode !== f._newMode) f.mode = `${f._oldMode} → ${f._newMode}`;
    delete f._oldMode;
    delete f._newMode;
  }
  return files;
}

function markNoEol(hunk) {
  const last = hunk.rows[hunk.rows.length - 1];
  if (last) last.noEol = true;
}

function newFile(rest) {
  const [oldPath, path] = splitGitLine(rest);
  return { path, oldPath, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] };
}

// `a/x b/x`. Unquoted paths may hold spaces, so split where both halves name the same file.
// Renames differ, but they always carry `rename from` / `rename to` lines that replace this guess.
function splitGitLine(rest) {
  if (rest.startsWith('"')) {
    const end = closingQuote(rest, 0);
    const a = unquote(rest.slice(0, end + 1));
    const b = unquote(rest.slice(end + 2));
    return [stripPrefix(a), stripPrefix(b)];
  }
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === ' ' && rest.slice(2, half) === rest.slice(half + 3)) {
    return [rest.slice(2, half), rest.slice(half + 3)];
  }
  const at = rest.indexOf(' b/');
  if (at > 0) return [stripPrefix(rest.slice(0, at)), stripPrefix(unquote(rest.slice(at + 1)))];
  return [rest, rest];
}

function readHeader(file, line) {
  const created = /^(new|deleted) file mode (\d+)/.exec(line);
  if (created) {
    file.status = created[1] === 'new' ? 'added' : 'deleted';
    file.kind = KINDS[created[2]] ?? 'file';
  }
  else if (line.startsWith('old mode ')) file._oldMode = line.slice(9);
  else if (line.startsWith('new mode ')) file._newMode = line.slice(9);
  else if (line.startsWith('index ')) {
    const blob = /\.\.([0-9a-f]+)/.exec(line)?.[1];
    if (blob && !/^0+$/.test(blob)) file.blob = blob;
  } else if (line.startsWith('rename from ')) {
    file.oldPath = unquote(line.slice(12));
    file.status = 'renamed';
  } else if (line.startsWith('rename to ')) {
    file.path = unquote(line.slice(10));
    file.status = 'renamed';
  } else if (line.startsWith('--- ')) {
    const p = headerPath(line.slice(4));
    if (p !== null) file.oldPath = p;
  } else if (line.startsWith('+++ ')) {
    const p = headerPath(line.slice(4));
    if (p !== null) file.path = p;
    else if (file.oldPath) file.path = file.oldPath;
  } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
    file.binary = true;
  }
}

function headerPath(raw) {
  // git appends a tab after names that contain whitespace.
  const value = raw.endsWith('\t') ? raw.slice(0, -1) : raw;
  if (value === '/dev/null') return null;
  return stripPrefix(unquote(value));
}

function stripPrefix(p) {
  return p.startsWith('a/') || p.startsWith('b/') ? p.slice(2) : p;
}

function closingQuote(s, from) {
  for (let i = from + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '"') return i;
  }
  return s.length - 1;
}

const ESCAPES = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, a: 7, '\\': 92, '"': 34 };

/** Decodes git's C-style quoting, including octal bytes of a UTF-8 sequence. */
export function unquote(s) {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes = [];
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = String.fromCodePoint(body.codePointAt(i));
    if (c !== '\\') {
      for (const b of Buffer.from(c, 'utf8')) bytes.push(b);
      i += c.length - 1;
      continue;
    }
    const next = body[++i];
    if (next >= '0' && next <= '7') {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else {
      bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** False when the file was written again after the diff was read: these are not the lines the diff shows. */
export const fitsDiff = (file, lines) => file.hunks.every((h) => h.rows.every((r) => r.t === 'del' || lines[r.n - 1] === r.s));

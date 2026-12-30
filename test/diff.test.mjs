import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDiff, unquote } from '../src/diff.mjs';

const MODIFIED = `diff --git a/src/a.txt b/src/a.txt
index 1111111..2222222 100644
--- a/src/a.txt
+++ b/src/a.txt
@@ -1,4 +1,4 @@ header text
 one
--- not a file header
+++ still content
 three
 four
\\ No newline at end of file
`;

test('reads a modified file, numbering both sides', () => {
  const [file] = parseDiff(MODIFIED);
  assert.equal(file.path, 'src/a.txt');
  assert.equal(file.status, 'modified');
  assert.equal(file.oldPath, undefined);
  assert.deepEqual([file.additions, file.deletions], [1, 1]);
  const [hunk] = file.hunks;
  assert.equal(hunk.section, 'header text');
  assert.deepEqual(
    hunk.rows.map((r) => [r.t, r.o, r.n, r.s]),
    [
      ['ctx', 1, 1, 'one'],
      ['del', 2, undefined, '-- not a file header'],
      ['add', undefined, 2, '++ still content'],
      ['ctx', 3, 3, 'three'],
      ['ctx', 4, 4, 'four'],
    ],
  );
  assert.equal(hunk.rows[4].noEol, true);
});

test('content that looks like a file header stays inside its hunk', () => {
  const files = parseDiff(MODIFIED + MODIFIED.replaceAll('a.txt', 'b.txt'));
  assert.deepEqual(files.map((f) => f.path), ['src/a.txt', 'src/b.txt']);
  assert.equal(files[0].hunks[0].rows.length, 5);
});

test('added, deleted, renamed and binary files', () => {
  const files = parseDiff(`diff --git a/new file.txt b/new file.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new file.txt\t
@@ -0,0 +1,2 @@
+a
+b
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 4444444..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old name.txt b/dir/new name.txt
similarity index 100%
rename from old name.txt
rename to dir/new name.txt
diff --git a/logo.png b/logo.png
index 5555555..6666666 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
  assert.equal(byPath['new file.txt'].status, 'added');
  assert.deepEqual(byPath['new file.txt'].hunks[0].rows.map((r) => r.n), [1, 2]);
  assert.equal(byPath['new file.txt'].hunks[0].oldStart, 1, 'an empty old side starts at the first line');
  assert.equal(byPath['gone.txt'].status, 'deleted');
  assert.equal(byPath['gone.txt'].hunks[0].newStart, 1);
  assert.equal(byPath['dir/new name.txt'].status, 'renamed');
  assert.equal(byPath['dir/new name.txt'].oldPath, 'old name.txt');
  assert.equal(byPath['logo.png'].binary, true);
  assert.ok(byPath['logo.png'].blob, 'a binary file is known by its content');
  assert.equal(byPath['run.sh'].mode, '100644 → 100755');
});

test('hunk headers without a count mean one line', () => {
  const [file] = parseDiff(`diff --git a/x b/x
--- a/x
+++ b/x
@@ -3 +3 @@
-old
+new
`);
  assert.deepEqual(file.hunks[0].rows.map((r) => [r.t, r.o ?? r.n]), [['del', 3], ['add', 3]]);
});

test('unquotes git path escapes, including UTF-8 bytes', () => {
  assert.equal(unquote('"a\\tb\\"c"'), 'a\tb"c');
  assert.equal(unquote('"\\321\\204.txt"'), 'ф.txt');
  assert.equal(unquote('plain.txt'), 'plain.txt');
  const [file] = parseDiff('diff --git "a/q\\"uote.txt" "b/q\\"uote.txt"\nnew file mode 100644\n');
  assert.equal(file.path, 'q"uote.txt');
});

test('a hunk is read whatever its heading holds, and so is a name with an emoji and a quote', () => {
  for (const odd of ['progress 1%\rdone', 'a\u2028b', 'a\u2029b']) {
    const [file] = parseDiff(`diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -9 +9 @@ ${odd}\n-old\n+new\n`);
    assert.deepEqual([file.additions, file.deletions, file.hunks[0].section], [1, 1, odd], JSON.stringify(odd));
  }
  assert.equal(unquote('"say \\"😀\\".txt"'), 'say "😀".txt');
});

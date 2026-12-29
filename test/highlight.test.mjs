import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const window = {};
vm.runInNewContext(await readFile(new URL('../ui/highlight.js', import.meta.url), 'utf8'), { window });
const { languageOf, tokenize } = window.DifficodeHighlight;
// Arrays made in the other context have another prototype, so copy them before comparing.
const tokens = (line, lang, st = {}) => Array.from(tokenize(line, lang, st), (pair) => Array.from(pair));

test('picks the language from the file name', () => {
  assert.deepEqual(['a/B.kt', 'x.TSX', 'Dockerfile', 'notes', 'a.unknown'].map(languageOf), ['kotlin', 'ts', 'sh', null, null]);
});

test('colouring never changes the text of a line', () => {
  const lines = ['', '  val s = "a\\"b" // x', "it's 'open", '/* a */ b /* c', '"""', '@Test fun `x y`() = 0x1F', 'key: "v" # c', '<!-- a', '\\', 'ж = 1'];
  for (const lang of ['kotlin', 'js', 'ts', 'py', 'sh', 'sql', 'data', 'json', 'css', 'html', null]) {
    const st = { fresh: true };
    for (const line of lines) assert.equal(tokens(line, lang, st).map(([s]) => s).join(''), line, `${lang}: ${line}`);
  }
});

test('marks keywords, strings, numbers and comments', () => {
  const got = Object.fromEntries(tokens('const a = "b" + 12; // c', 'js'));
  assert.deepEqual([got.const, got['"b"'], got['12'], got['// c']], ['k', 's', 'n', 'c']);
});

test('a block comment carries over to the next line', () => {
  const st = {};
  tokens('a /* start', 'js', st);
  assert.deepEqual(tokens('end */ return', 'js', st), [['end */', 'c'], [' ', ''], ['return', 'k']]);
});

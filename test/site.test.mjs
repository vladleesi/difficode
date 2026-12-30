import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import http from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serveSite } from '../scripts/serve-site.mjs';

const at = (name) => new URL(`../${name}`, import.meta.url);

test('every local file the landing page and the readme name is there', async () => {
  const html = await readFile(at('site/index.html'), 'utf8');
  const used = [...html.matchAll(/(?:src|href|poster)="([^"#:]+)(?:#[^"]*)?"/g)].map((m) => m[1]).filter((name) => !['./', 'demo/'].includes(name)); // the demo is built for each deployment
  assert.ok(used.includes('review.webm') && used.includes('poster.webp'), used.join(' '));
  for (const name of used) await access(at(`site/${name}`));

  const css = await readFile(at('site/site.css'), 'utf8');
  for (const [, name] of css.matchAll(/url\("([^"]+)"\)/g)) await access(at(`site/${name}`));

  const readme = await readFile(at('README.md'), 'utf8');
  const linked = [...readme.matchAll(/\]\(([^)#:]+)\)|src="([^":]+)"/g)].map((m) => m[1] ?? m[2]);
  assert.ok(linked.includes('docs/review.webp') && linked.includes('site/mark.svg'), linked.join(' '));
  for (const name of linked) await access(at(name));
});

test('search engines and link previews get a complete and matching description', async () => {
  const html = await readFile(at('site/index.html'), 'utf8');
  const site = 'https://vladleesi.dev/difficode/';
  const meta = (name) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(html)?.[1];
  assert.equal(/<link rel="canonical" href="([^"]*)"/.exec(html)[1], site);
  assert.equal(meta('og:url'), site);
  assert.equal(meta('og:description'), meta('description'));
  assert.ok(/<title>([^<]*)</.exec(html)[1].length <= 60, 'longer titles are cut in results');
  assert.ok(meta('description').length <= 160, 'longer descriptions are cut in results');
  assert.equal(html.match(/<h1/g).length, 1);
  assert.match(await readFile(at('site/sitemap.xml'), 'utf8'), new RegExp(`<loc>${site}</loc>`));

  const data = JSON.parse(/<script type="application\/ld\+json">([^]*?)<\/script>/.exec(html)[1])['@graph'];
  assert.deepEqual(data.map((item) => item['@type']), ['SoftwareApplication', 'WebPage', 'VideoObject']);
  assert.equal(data[1].description, meta('description'));

  const named = [...html.matchAll(/"https:\/\/vladleesi\.dev\/difficode\/([\w.-]+)"/g)].map((m) => m[1]);
  assert.ok(named.includes('share.png') && named.includes('review.mp4'), named.join(' '));
  for (const name of named) await access(at(`site/${name}`));
  const picture = await readFile(at('site/share.png'));
  assert.deepEqual([picture.readUInt32BE(16), picture.readUInt32BE(20)], [Number(meta('og:image:width')), Number(meta('og:image:height'))]);
});

test('the landing page and the readme give agents the same instructions', async () => {
  const readme = /```md\n([^]*?)```/.exec(await readFile(at('README.md'), 'utf8'))[1];
  const page = /id="agent-text">([^]*?)<\/p>/.exec(await readFile(at('site/index.html'), 'utf8'))[1];
  assert.equal(page, readme.trim().replace(/\s+/g, ' '));
});

test('the guides and the skill name only commands, options and exit codes that exist', async () => {
  const help = execFileSync(process.execPath, [fileURLToPath(at('bin/difficode.mjs')), '--help'], { encoding: 'utf8' });
  for (const name of ['README.md', 'CONTRIBUTING.md', 'docs/agents.md', 'docs/compare.md', 'skills/difficode-review/SKILL.md']) {
    const text = await readFile(at(name), 'utf8');
    const calls = [...text.matchAll(/^ *(?:npx )?(difficode .*)$|`(?:npx )?(difficode [^`]*)`/gm)].map((m) => (m[1] ?? m[2]).split('#')[0]);
    for (const [option] of calls.join('\n').matchAll(/--[a-z]+/g)) assert.match(help, new RegExp(`[ ,]${option} `), `${name}: ${option}`);
    for (const [, link] of text.matchAll(/\]\(((?:\.\.\/)*[\w./-]+)(?:#[\w-]+)?\)/g)) await access(new URL(link, at(name)));
  }
});

test('the skill follows the format that skills.sh and the agents read', async () => {
  const skill = await readFile(at('skills/difficode-review/SKILL.md'), 'utf8');
  const [, head] = /^---\n([^]*?)\n---\n/.exec(skill);
  const field = (name) => new RegExp(`^${name}: (.+)$`, 'm').exec(head)?.[1];
  assert.equal(field('name'), 'difficode-review', 'the name is the one of its folder');
  assert.ok(field('description').length <= 1024 && !field('description').includes(': '), 'longer or unquoted text with a colon is not read');
  const { version } = JSON.parse(await readFile(at('package.json'), 'utf8'));
  assert.ok(skill.includes(`npx -y difficode@${version.split('.')[0]}\``), 'npx takes the major version these steps are for');
});

test('the local site server sends pages and video ranges, and nothing outside the site', async () => {
  const server = await serveSite();
  const { port } = server.address();
  const get = (url, headers) => fetch(`http://127.0.0.1:${port}${url}`, { headers });
  try {
    const page = await get('/');
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(await page.text(), /<h1>/);

    const { length } = await readFile(at('site/review.mp4'));
    const part = await get('/review.mp4', { Range: 'bytes=0-1' });
    assert.deepEqual([part.status, part.headers.get('content-range')], [206, `bytes 0-1/${length}`]);
    assert.equal((await part.arrayBuffer()).byteLength, 2);
    assert.equal((await get('/review.mp4', { Range: `bytes=${length}-` })).status, 416);
    assert.equal((await fetch(`http://127.0.0.1:${port}/review.mp4`, { method: 'HEAD' })).headers.get('content-length'), String(length));

    assert.equal((await get('/none.html')).status, 404);
    assert.equal((await get('/%E0%A4%A')).status, 400);
    // fetch tidies "..", so this one is sent as it is.
    const outside = await new Promise((resolve) => http.get({ port, host: '127.0.0.1', path: '/..%2fpackage.json' }, (res) => resolve(res.resume().statusCode)));
    assert.equal(outside, 404);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

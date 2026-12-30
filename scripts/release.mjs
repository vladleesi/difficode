// Publishes the version in package.json to npm and as a tag and a GitHub release, once. CI runs it
// on main after every check has passed, and npm trusts that workflow, so there is no token. Usage: node scripts/release.mjs [--check]
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(version) {
  const m = SEMVER.exec(version);
  if (!m) throw new Error(`"${version}" is not a MAJOR.MINOR.PATCH version.`);
  return m.slice(1).map(Number);
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** True when `version` is new, false when it is already tagged. A version below the newest tag is an error. */
export function isNew(version, tags) {
  const wanted = parseVersion(version);
  const released = tags.filter((tag) => tag[0] === 'v' && SEMVER.test(tag.slice(1))).map((tag) => parseVersion(tag.slice(1)));
  if (released.some((v) => compare(v, wanted) === 0)) return false;
  const newest = released.sort(compare).at(-1);
  if (newest && compare(wanted, newest) < 0) throw new Error(`${version} is lower than the released ${newest.join('.')}.`);
  return true;
}

/** The changelog text under `## <version>`. */
export function notesFor(changelog, version) {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((s) => s.split(/\s/, 1)[0] === version);
  const notes = section?.slice(section.indexOf('\n') + 1).trim();
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}.`);
  return notes;
}

async function main(checkOnly) {
  const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  const read = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');
  const { name, version } = JSON.parse(await read('package.json'));
  const lock = JSON.parse(await read('package-lock.json'));
  if (lock.version !== version) throw new Error(`package-lock.json says ${lock.version}, package.json ${version}. Run npm install.`);
  const notes = notesFor(await read('CHANGELOG.md'), version);
  const refs = run('git', 'ls-remote', '--tags', '--refs', 'origin');
  const tags = refs.split('\n').filter(Boolean).map((line) => line.split('refs/tags/')[1]);
  if (!isNew(version, tags)) return console.log(`v${version} is already released.`);
  if (checkOnly) return console.log(`v${version} will be released.`);

  const [{ filename }] = JSON.parse(run('npm', 'pack', '--json'));
  // npm goes first and may already have the version: a release that failed half-way can run again.
  const published = [].concat(JSON.parse(run('npm', 'view', name, 'versions', '--json')));
  if (!published.includes(version)) console.log(run('npm', 'publish', `./${filename}`, '--access', 'public'));
  const commit = run('git', 'rev-parse', 'HEAD');
  console.log(run('gh', 'release', 'create', `v${version}`, filename, '--target', commit, '--title', version, '--notes', notes));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const known = args.every((arg) => arg === '--check');
  const done = known ? main(args.length > 0) : Promise.reject(new Error(`unknown option: ${args.join(' ')}. Only --check exists.`));
  done.catch((err) => {
    console.error(`release: ${err.message}`);
    process.exitCode = 1;
  });
}

# difficode

[![CI](https://img.shields.io/github/actions/workflow/status/vladleesi/difficode/ci.yml?branch=main&style=for-the-badge&label=checks)](https://github.com/vladleesi/difficode/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/vladleesi/difficode?style=for-the-badge&color=ffd633)](https://github.com/vladleesi/difficode/releases/latest) [![MIT](https://img.shields.io/github/license/vladleesi/difficode?style=for-the-badge&color=171a16)](LICENSE)

**Your agent changed eight files. Read them like a pull request, before there is one.**

difficode opens the change in your browser. Comment on the lines, press send, and your agent
gets the review in its terminal and starts fixing.

![In a terminal, the agent reports what it changed and gives a link. The change is reviewed in the browser and sent. Back in the terminal, the agent prints the review and fixes the open thread.](docs/review.gif)

## Install

```sh
npm install -g github:vladleesi/difficode
```

You need [Node](https://nodejs.org) 20.12 or newer and git. Works on macOS, Linux and Windows,
in Chrome, Edge, Firefox and Safari.

## Review something

Run it in any repository and open the link:

```sh
difficode                # uncommitted changes, new files included
difficode main           # everything since a branch or commit
difficode main...HEAD    # only what this branch added
difficode --staged       # staged changes
```

- **Comment** by clicking a line number. Drag for a range.
- **Answer** the notes your agent left on its own code.
- **Tick Viewed** as you go. Files that don't change stay ticked in the next round.
- **Changed your mind?** You have 10 seconds to undo after you submit.

Press `?` for the keyboard shortcuts. There is a dark theme too.

## Teach your agent

Paste this into `AGENTS.md` or `CLAUDE.md`:

```md
When a change is ready for review, run `difficode --detach` and give me the link it prints.
Then run `difficode wait`. If it exits with code 3, run it again. Act on the review it prints:
"approved" means continue, "changes requested" means fix every open thread first, and
"comments only" means answer the questions before changing code.
```

Using [agent-guidelines](https://github.com/vladleesi/agent-guidelines) 4.14 or newer? It is
already in there.

The review comes back as Markdown, with the code next to every comment, or as JSON with
`--format json`. Your agent can explain itself too: `--summary` adds a text above the diff and
`--notes` puts questions on single lines. `difficode --help` has the rest.

## It stays on your machine

The server listens on 127.0.0.1 only, and each link works for one session. Drafts and the last
review live in `.git/difficode/`. difficode never touches your files, index or history, and has
no dependencies to audit.

## Work on difficode

```sh
npm test                                             # no install needed
npm ci && npx playwright install && npm run test:browser
scripts/sample-repo.sh /tmp/sample && (cd /tmp/sample && difficode)
```

To release, open a pull request from a branch named after the full
[semantic version](https://semver.org), such as `release-0.2.0`. Raise the version there with
`npm version --no-git-tag-version` and add its notes to [CHANGELOG.md](CHANGELOG.md). Once it is
merged and the checks pass on `main`, CI publishes the tag, the release and the
[landing page](https://vladleesi.dev/difficode/).

[MIT](LICENSE). Google Sans Flex and JetBrains Mono are under the [SIL Open Font License](ui/fonts).

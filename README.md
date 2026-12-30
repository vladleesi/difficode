<img src="site/mark.svg" width="64" height="64" alt="">

# difficode

[![CI](https://img.shields.io/github/actions/workflow/status/vladleesi/difficode/ci.yml?branch=main&style=for-the-badge&label=checks)](https://github.com/vladleesi/difficode/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/vladleesi/difficode?style=for-the-badge&color=ffd633)](https://github.com/vladleesi/difficode/releases/latest) [![MIT](https://img.shields.io/github/license/vladleesi/difficode?style=for-the-badge&color=d1382c)](LICENSE)

**Your agent changed eight files. Read them like a pull request, before there is one.**

difficode opens the change in your browser. Comment on the lines, press send, and your agent
gets the review in its terminal and starts fixing. See it on
[vladleesi.dev/difficode](https://vladleesi.dev/difficode/).

![In a terminal, Claude Code reports what it changed and gives a link. The change is reviewed in the browser and sent. Back in the terminal, Claude reads the review and fixes both threads.](docs/review.webp)

## Install

```sh
npm install -g difficode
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
- **Look again** after the fixes. Threads you left open come back with your agent's answers,
  and "Since last review" shows only what is new.
- **Keep reading** while your agent works. The link always opens the latest code. When it changes
  while you read, the page says so and loads it when you ask.
- **Changed your mind?** You have 10 seconds to undo after you submit, or send it
  right away and close the tab.
- **Search** the whole diff with `Ctrl F` or `⌘F`, also the files the browser's own search misses.

Press `?` for the keyboard shortcuts. There is a dark theme too.

## Teach your agent

Paste this into `AGENTS.md` or `CLAUDE.md`:

```md
When a change is ready for review, run `difficode --detach`, then start `difficode wait` in the
background. End your message with a short report and the link, so I can open it. If you can't run
commands in the background, send me the link in a message before you wait. If `difficode wait`
exits with code 3, run it again. When the review arrives, act on it: "approved" means continue,
"changes requested" means fix every open thread first, and "comments only" means answer the
questions before changing code. If you change anything after an approval, open another review
before the commit. Run `difficode clean` only after the approved change is committed, or merged if
I reviewed a whole branch.
```

Using [agent-guidelines](https://github.com/vladleesi/agent-guidelines) 4.14.1 or newer? It is
already in there.

The review comes back as Markdown, with the code next to every comment, or as JSON with
`--format json`. Your agent can explain itself too: `--summary` adds a text above the diff and
`--notes` puts questions on single lines or answers your open threads.
[The formats](docs/format.md) are documented and versioned. `difficode --help` has the rest.

## It stays on your machine

The server listens on 127.0.0.1 only, and each link works for one session. Drafts, the last review
and a copy of the reviewed files live in `.git/difficode/`. difficode never touches your files, index
or history, and has no dependencies to audit.

The copies let your next review show only what is new, so they stay until the work is committed, or
merged if you review a whole branch. Your agent then runs `difficode clean`, or you do. Threads you
left open are kept. After it, the next review shows its whole change again.

## Work on difficode

```sh
npm test                                             # no install needed
npm run coverage                                     # the same with limits, on Node 24
npm ci && npx playwright install && npm run test:browser
npm run site                                         # the landing page on port 8000
scripts/sample-repo.sh /tmp/sample && (cd /tmp/sample && difficode)
```

To release, open a pull request from a branch named after the full
[semantic version](https://semver.org), such as `release-0.2.0`. Raise the version there with
`npm version --no-git-tag-version` and add its notes to [CHANGELOG.md](CHANGELOG.md). Once it is
merged and the checks pass on `main`, CI publishes it to
[npm](https://www.npmjs.com/package/difficode), the tag, the release and the
[landing page](https://vladleesi.dev/difficode/).

[MIT](LICENSE). Google Sans Flex and JetBrains Mono are under the [SIL Open Font License](ui/fonts).

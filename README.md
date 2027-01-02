<img src="site/mark.svg" width="64" height="64" alt="">

# difficode

[![Latest release](https://img.shields.io/github/v/release/vladleesi/difficode?style=flat-square&label=Release)](https://github.com/vladleesi/difficode/releases/latest)
[![Tests on main](https://img.shields.io/github/actions/workflow/status/vladleesi/difficode/ci.yml?branch=main&event=push&label=Tests&style=flat-square)](https://github.com/vladleesi/difficode/actions/workflows/ci.yml?query=branch%3Amain)
[![npm](https://img.shields.io/badge/npm-CB3837?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/difficode)
[![Node.js 20.12+](https://img.shields.io/badge/Node.js-20.12%2B-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](#start)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black)](https://developer.mozilla.org/docs/Web/JavaScript)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)

**Your agent changed eight files. Read them like a pull request, before there is one.**

difficode opens the change in your browser. Comment on the lines, press send, and your agent
gets the review in its terminal and starts fixing. It works with Claude Code, Codex, OpenCode and any other
agent that can run a command.

[![Try the demo](docs/try-the-demo.svg)](https://vladleesi.dev/difficode/demo/)

Review a sample change in your browser, without installing anything. More on the
[website](https://vladleesi.dev/difficode/).

![In a terminal, Claude Code reports what it changed and gives a link. The change is reviewed in the browser and sent. Back in the terminal, Claude reads the review and fixes both threads.](docs/review.webp)

## Start

Run this in a repository with changes, and open the link it prints:

```sh
npx difficode
```

To keep it, and to let your agent use it, install it:

```sh
npm install -g difficode
```

You need [Node](https://nodejs.org) 20.12 or newer and git. Works on macOS, Linux and Windows,
in Chrome, Edge, Firefox and Safari.

## Review something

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

Install the skill, and ask for a review whenever you want one:

```sh
npx skills add vladleesi/difficode
```

Or have your agent ask you after every change. Paste this into `AGENTS.md` or `CLAUDE.md`:

```md
When a change is ready for review, run `difficode --detach`, then start `difficode wait` in the
background. End your message with a short report and the link, so I can open it. If you can't run
commands in the background, send me the link in a message before you wait. If `difficode wait`
exits with code 3, run it again. Code 4 means there is no review, so ask me. When the review arrives,
act on it: "approved" means continue, but not commit or push unasked, "changes requested" means fix
every open thread first, and "comments only" means answer the questions before changing code. If you
change anything after an approval, open another review before the commit. Run `difficode clean` only
after the approved change is committed, or merged if I reviewed a whole branch.
```

Using [agent-guidelines](https://github.com/vladleesi/agent-guidelines) 4.14.1 or newer? It is
already in there. Codex needs one more line, because its sandbox stops difficode:
[set up your agent](docs/agents.md).

The review comes back as Markdown, with the code next to every comment, or as JSON with
`--format json`. Your agent can explain itself too: `--summary` adds a text above the diff, `--reply`
answers your open threads, and `--notes` puts questions on single lines.
[The formats](docs/format.md) are documented and versioned. `difficode --help` has the rest.

## It stays on your machine

The server listens on 127.0.0.1 only, and each link works for one session. Drafts, the last review
and a copy of the reviewed files live in `.git/difficode/`. difficode never touches your files, index
or history, and has no dependencies to audit.

The copies let your next review show only what is new, so they stay until the work is committed, or
merged if you review a whole branch. Your agent then runs `difficode clean`, or you do. It also closes
the open threads of a review you approved, and keeps all others. After it, the next review shows its
whole change again.

## More

- [Set up Claude Code, Codex, OpenCode or another agent](docs/agents.md)
- [The formats for agents and scripts](docs/format.md)
- [difficode compared with difit, Crit and Diffle](docs/compare.md)
- [Work on difficode](CONTRIBUTING.md) and [report a security problem](SECURITY.md)

## License

difficode is under the [MIT license](LICENSE), its typefaces under the [SIL Open Font License](ui/fonts).

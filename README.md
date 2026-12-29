# difficode

Review your coding agent's changes in the browser. Comment on the diff, submit, and the
review is printed in the agent's terminal.

Runs locally, with no dependencies besides Node and git.

## Install

Needs Node 20.12 or newer and git.

```sh
npm install -g github:vladleesi/difficode
```

## Use

Run it in any repository and open the link it prints:

```sh
difficode                # uncommitted changes, new files included
difficode main           # everything since a branch or commit
difficode main...HEAD    # only what this branch added
difficode --staged       # staged changes
```

Click a line number to comment, or drag for a range. Tick **Viewed** as you go, then
**Finish review**. You have 10 seconds to undo before it is sent. Press `?` for shortcuts.

## Use with an agent

Paste into `AGENTS.md` or `CLAUDE.md`:

```md
When a change is ready for review, run `difficode --detach` and give me the link it prints.
Then run `difficode wait`. If it exits with code 3, run it again. Act on the review it prints:
"approved" means continue, "changes requested" means fix every open thread first, and
"comments only" means answer the questions before changing code.
```

The agent can add a summary with `--summary` and inline notes with `--notes`.
See `difficode --help` for every option and exit code.

## Privacy

The server listens on 127.0.0.1 only, and the link works for one session. Drafts and the last
review stay in `.git/difficode/`. Your files, index and history are never changed.

## Develop

```sh
npm test
scripts/sample-repo.sh /tmp/sample && (cd /tmp/sample && difficode)
```

Tested on macOS and Linux. Windows is untested.

Fonts: Google Sans Flex and JetBrains Mono, under the [SIL Open Font License](ui/fonts).

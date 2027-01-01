---
name: difficode-review
description: Ask the user to review your code changes in their browser with difficode, then act on their line comments. Use it when the user wants to read or comment on a change themselves, names difficode, or has told you to get their review before a commit. Do not use it when the user asks you to review code.
license: MIT
compatibility: Needs git, Node 20.12 or newer, and a browser on the same computer.
---

# Get the user's review with difficode

difficode shows a git change as a diff in the user's browser. The user comments on lines and submits, and the review is
printed for you as Markdown.

## The command

Run `difficode --version`. If the command is missing, write `npx -y difficode@1` instead of `difficode` in every command
below. Do not install it globally unless the user asks.

difficode writes to the git directory and opens a port on 127.0.0.1. If your commands run in a sandbox that forbids
this, ask the user for permission to run difficode outside of it. Do not work around the sandbox.

## Steps

1. Open the review and keep the link it prints:

   ```sh
   difficode --detach --summary "What changed and why, in a few sentences."
   ```

   Write no backticks and no `$` in the text, because the shell would run them. A long text can come from a file outside
   the repository: `--summary @/path/to/summary.md`.

   This shows the uncommitted changes, new files included. To review something else, name it: `difficode main --detach`
   for everything since `main`, `difficode main...HEAD --detach` for only what this branch added, or `--staged`.
   Exit code 1 means that there is nothing to review. `difficode stop` cancels a review you opened by mistake.

2. Start `difficode wait` in the background, and end your message with a short report and the link. If you cannot run
   commands in the background, send the link in a message before you wait. `difficode wait` gives up after 540 seconds.
   If your commands have a shorter limit, set a lower one with `--timeout <seconds>`.

3. Look at the exit code of `difficode wait`:
   - `0`: the review is printed. Go on with step 4.
   - `3`: no review yet. Run it again.
   - `4`: there is no session, or it ended without a review. Ask the user before you open another.

4. Act on the verdict at the top of the review:
   - **approved**: go on, also with open threads. Answer those in your message, not in another review. An approval
     accepts the code. It is not a request to commit, push or publish.
   - **changes requested**: fix every open thread, then open the next review with an answer to each one.
   - **comments only**: change no code yet. Open the next review with an answer to each open thread.

5. If you change anything after a review, open another one before the commit. The user can then look at only what is new.

6. Run `difficode clean` only after the approved change is committed, or merged if the user reviewed a whole branch. It
   deletes difficode's own copies, never files of the project. It also closes the open threads of the approved review, so
   answer them in your message first.

## Answers

Answer every open thread: say what you did, or why not. `t1` is the id printed with the thread in the last review:

```sh
difficode --detach --summary "Second round." --reply t1="Done, the rate is now a constant." --reply t2="Kept, because..."
```

The rule for backticks and `$` holds here too. If `--reply` is an unknown option, difficode is older than 1.1.0: use
`npx -y difficode@1` instead, and tell the user.

## Questions on single lines

They need a JSON file outside the repository and `--notes <file>`. If you may not write one, ask in the summary.

```json
[
  { "path": "src/app.js", "line": 31, "body": "Is 20% right for every country?" }
]
```

`line` is the number in the new file. For a removed line, add `"side": "old"` and use its old number. A note without a
reply does not come back, so ask again if you still need the answer.

Never put secrets in an answer, a note or a summary.

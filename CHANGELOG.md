# Changelog

Versions follow [Semantic Versioning](https://semver.org).

## 1.2.0

- Open threads of a review you approved no longer come back after the work is done. `difficode clean`, which your agent
  runs after the commit or merge, closes them. Before that, they still come back. Threads of a review with another
  verdict are kept, and so are comments you did not send.
- When you approve with open threads, the page and the review your agent gets say so.

## 1.1.2

- A new button next to a file name, or the `f` key, finds that file in the list on the left. It opens its
  folders, empties the filter and scrolls to it.

## 1.1.1

- A click anywhere on the line with a file name opens or closes the file, not only the arrow.
- That line shows how many threads the file has, so a closed file no longer hides them.
- A shared link to the website shows a new picture: a comment on a line, and the review your agent gets. Its text is
  larger, and it starts with `npx difficode`.

## 1.1.0

- Your agent can answer your comments with `--reply t1="Done."`, without a file. Many agents may run difficode, but not
  write files outside the project, so their answers did not reach the comments.
- When a review could not be started, `difficode wait` no longer prints the one before it as if it were new. When it prints
  a review that was already sent, it says how long ago that was.
- On Windows, `difficode stop` and a new review let the open one end by itself. A review that is just being sent is no
  longer cut off.
- An open review no longer brings back the folder of a git worktree that was removed. The page says that it can no
  longer save.

## 1.0.1

The review page is the same as in 1.0.0. This version makes it easier to start with.

- [The review page can be tried](https://vladleesi.dev/difficode/demo/) on the website with a sample change, without an
  install.
- A skill teaches your agent to ask for a review: `npx skills add vladleesi/difficode`. There are
  [guides](docs/agents.md) for Claude Code, Codex and OpenCode.
- The README and the website start with `npx difficode`, which needs no install.
- [How difficode compares](docs/compare.md) with similar tools.
- On a Mac, `difficode wait` could end with an error and exit code 1 when the program that reads its output stopped early.
  The review was not lost.
- On the website, the menu closes when a phone is turned, and buttons that need JavaScript are not shown without it.

## 1.0.0

From this version on, the options, the exit codes and the formats in [docs/format.md](docs/format.md) stay compatible
until the next major version.

- When it runs through `npx`, difficode's hints say `npx difficode wait` and so on. Without uncommitted changes, it says
  how to look at the last commit.
- When a sandbox stops difficode, as the one of Codex does, it says what is missing and [how to allow it](docs/agents.md),
  instead of printing a stack trace. A sandbox that blocks connections no longer makes `difficode wait` report an open
  review as ended.
- After an approval with open threads, the review no longer asks the agent for another round. It says when to run
  `difficode clean`, as after every approval, and that notes without a reply do not come back.
- When a new review replaces one that is still open, difficode says that the old link no longer works.
- An open review page no longer gets in the way of your agent's `git add` or `git commit`. Its check for new code could
  hold git's lock for a moment, and the command then failed with `index.lock: File exists`.
- A changed submodule is shown with any `diff.submodule` setting. With `log` it was missing.
- A repository that uses SHA-256 can be reviewed before its first commit.
- When the system refuses a port, difficode takes another one, as it does for a port in use. Windows does this for ranges
  of ports it keeps for itself.
- After a restart of the computer, `difficode wait` no longer takes another program for the review that was open.
- `difficode clean` no longer deletes anything while a busy session is slow to answer.

Comments are safer:

- A second tab no longer erases what you wrote in the first. It says that the review went on elsewhere and offers to load
  it.
- A comment is saved also when you reload or close the page right after adding it. Text you have not added yet is dropped
  only after a question, and Escape or Cancel needs a second press for it.
- When difficode stops while you write, keep the tab open. After a restart you can send the review from there, as long as
  the code and the agent's notes are the same.
- That changes are not being saved is now said where you can see it, however far you scrolled.
- A comment of more than 20,000 characters is refused with the reason. Before, its end was cut without a word.
- On macOS and Linux, a review that is being sent in the moment the session ends still reaches the agent.
- A comment stays on its own line when others in the file read the same. When its code is gone, it says so instead of
  moving to a line that looks alike.
- Open threads come along when the agent creates a branch or commits without one. Threads that wait for another branch
  are mentioned when a review starts.
- Stored comments that are damaged or cannot be read are kept and reported, not overwritten.

The review says what you meant:

- "Approve" is no longer kept from an early look at the dialog. The suggestion follows your comments until you choose.
- A change is no longer missing when the code above it contains a rare line separator or a lone carriage return.
- A file that became a symlink is one file. New executables, and changes of a file's mode next to other changes, are named.
- "Since last review" no longer misses a change of only the last line end, of a mode, or of bytes that are not UTF-8.
- With `core.autocrlf`, as in Git for Windows, comments follow their lines, and `git add` alone is no change.
- Hidden lines of a file that has changed meanwhile are not mixed with the older ones on the page.
- Comments show all of their text around code in backticks.
- In Safari, "Undo" has the keyboard after submitting, as in other browsers.

For agents:

- Two reviews started at the same time no longer leave a server that nobody can stop, and `difficode wait` goes on when
  another review replaces the one it waits for.
- `--summary` and `--notes` can read from a pipe with `--detach`. Notes with `null` fields or a byte order mark work, and
  what does not fit is said.
- `difficode stop` ends a review in the foreground with exit code 4, as documented, and not with 130.
- `difficode stop` tells a review that is too busy to answer (exit code 3) from none at all (4).
- An empty value, such as `--timeout ""`, is refused. It counted as 0.
- `HTTP_PROXY` no longer hides an open review from `wait`, `stop` and `clean`.
- `--staged` names files it leaves out because of merge conflicts.
- A review of thousands of committed files opens in a second instead of a quarter of a minute.

## 0.6.1

There is no 0.6.0 on npm. Its release was stopped by a check, and everything in it is here.

- `difficode clean` deletes the stored review and the copies of the reviewed files in `.git/difficode/`. Open threads
  and a review you have not sent are kept, and it does nothing while a review is open. To review against a branch
  named `clean`, write `heads/clean`.
- An approval without open threads tells the agent to run it after the commit, or after the merge when a whole branch
  was reviewed. Until then, "Since last review" still works if the agent changes something more. The text for
  `AGENTS.md` says so too.
- Opening or reloading the link shows the code as it is now. Before, it showed the code from when the review started
  and offered the new one a few seconds later. The notice still comes when the code changes while you read.
- Tabs and buttons no longer jump when the diff takes long to load.
- When another tab went on to newer code, a tab with the older code says so and no longer saves over it.

## 0.5.0

- `Ctrl F` (`⌘F` on a Mac) searches the whole diff, its file names and its comments. It also looks into files that are
  closed or far down, which the browser's own search misses. Press it again for the browser's own search.
- The formats an agent can rely on are described in [docs/format.md](docs/format.md) and carry a version. **The JSON
  review changed for this:** it has `formatVersion`, comments are by `reviewer` instead of `you`, quoted lines have
  `type` and `text` instead of `t` and `s`, times are ISO dates, `sent` is now `sentBefore` and always there, and
  `verdictLabel` is gone. The Markdown review is the same.
- Lines are 24px high, so that every line number is large enough to hit, and screen readers hear the names of the
  columns.
- The theme button keeps the right name when the system changes its theme.
- The top bar fits on narrow phones.
- The comment box says that dragging over line numbers includes more lines, until you have done it once.
- The diff has the same order as the file list: folders first, then files.
- Lines from number 1000 on no longer take twice the height.

## 0.4.0

- "Since last review" shows only what changed after your last review, compared with the code you saw then. Files with
  an open thread stay in sight. The `r` key switches.
- When the code changes while you review it, a notice says which files, without moving the page. "Load new code" brings
  it in. Your comments follow their lines, and files that did not change stay viewed.
- For this, difficode keeps a copy of the reviewed files in `.git/difficode/` until the next review is sent.
- The landing page keeps its layout when its typeface arrives late, also on Windows.

## 0.3.0

- Open threads come back in the next review. Each one follows its code when lines move. When that code is gone, the
  thread shows what it looked like when you commented.
- Agents can answer your threads: every open thread in the review has an id, and `--notes` takes
  `{ "thread", "body" }`. New answers are marked, and difficode tells the agent which threads it has not answered.
- The top of the page says how many threads are still open from your last review and takes you to the first one.
- Approving with open threads keeps them open, without blocking the agent. Resolve a thread to close it.
- Threads of another branch wait until you review that branch again.
- Comments the agent already got can no longer be edited or deleted. Reply or resolve instead.
- The recording on the landing page no longer jumps a little while the page opens.

## 0.2.1

- The "Viewed" checkbox is larger and softer, turns yellow like the progress bar, and draws its tick.
  With reduced motion it changes at once.
- The top bar shows the branch and what is compared in one clear line, and shortens long names.
- Text no longer jumps when a page is opened or refreshed, on the review page and on the landing page.
- The keyboard stays in place when a folder, hidden lines or a comment box opens or closes. The two lists on the left
  work as tabs with the arrow keys.
- `j` and a click in the file list keep the chosen file when it is a short one at the end, so `v` marks the right file.
- In a narrow window the file list closes with Escape, with a click on the diff, and after choosing a comment.
- Escape that ends a word in a Japanese, Chinese or Korean input method no longer closes the comment box.
- Screen readers get headings for files, a name for every checkbox, and the countdown once. High contrast mode shows
  what is chosen, and on touch screens Edit and Delete are always visible.
- The review page forbids turning text into HTML (Trusted Types).
- The landing page answers common questions, and links to it show a preview picture.

## 0.2.0

- Works on Windows. In PowerShell, `difficode --detach` returns once it has printed the link, no
  console window opens, and saving a review no longer fails while `difficode wait` reads it.
- Works in Safari and Firefox. In Safari, line numbers stay out of copied code, and "Delete for
  good?" goes back to "Delete" when you click elsewhere.
- "Send now and close tab" skips the 10-second wait.
- One screen after submitting: it shows the whole review, with "Copy Markdown", and stays in place when
  the review is sent.
- Undo no longer reports success when the review is already on its way to the agent.
- A comment box opened near the bottom of the window scrolls into view.
- Line numbers, code comments, changed words and small labels are easier to read in both themes. The page fits a phone screen,
  and code lines are tall enough to tap there.
- Licensed under MIT.
- On npm: `npm install -g difficode` installs the last release. The old command, straight from GitHub,
  fails with npm 12.
- Each release has a package to install a fixed version from.

## 0.1.0

- First version: review a change in the browser and get the review back in the terminal.

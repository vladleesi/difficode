# Formats

What an agent or a script can rely on: the review as JSON, the notes it can send, and the exit codes.

## What stays the same

- `formatVersion` is raised only when a field is removed or changes its meaning.
- New fields can appear at any time, so ignore the ones you don't know.
- From 1.0 on, options, exit codes and these formats change only in a way that breaks nothing, until the next
  major version.
- The Markdown review is written to be read. Its wording can change, so parse the JSON instead.
- Files in `.git/difficode/` belong to difficode. Use `difficode wait` to get a review and
  `difficode clean` to delete them.

## The review

`difficode --format json` and `difficode wait --format json` print one object:

```json
{
  "formatVersion": 1,
  "verdict": "changes",
  "summary": "Name the rate.",
  "repo": "shop",
  "branch": "main",
  "compare": { "from": "HEAD", "to": "working tree" },
  "files": { "total": 2, "additions": 3, "deletions": 1, "notViewed": ["src/new.js"] },
  "threads": [
    {
      "id": "t1",
      "path": "src/app.js",
      "start": { "side": "new", "line": 30 },
      "end": { "side": "new", "line": 31 },
      "outdated": null,
      "resolved": false,
      "quote": [
        { "type": "context", "text": "const total = sum(items);" },
        { "type": "removed", "text": "const tax = 0;" },
        { "type": "added", "text": "const tax = total * 0.2;" }
      ],
      "comments": [
        { "id": "c1", "author": "reviewer", "body": "What is 0.2?", "at": "2026-12-30T10:00:00.000Z", "sentBefore": true },
        { "id": "c2", "author": "agent", "body": "The tax rate.", "at": null, "sentBefore": false }
      ]
    }
  ],
  "unansweredAgentNotes": 0
}
```

| Field | Meaning |
| --- | --- |
| `verdict` | `approve`, `changes` (fix the open threads first) or `comment` (answer before changing code) |
| `summary` | What the reviewer wrote about the whole change. Can be empty |
| `compare` | What was compared: names of revisions, `working tree` or `staged changes` |
| `files.notViewed` | Files the reviewer did not mark as viewed |
| `threads` | Every thread with a comment from the reviewer, resolved ones too |
| `threads[].path` | `null` for a general comment |
| `threads[].start`, `end` | First and last line. `side` is `old` or `new`. Both `null` for a comment on a whole file |
| `threads[].outdated` | Where the thread was before its code changed, as text. `null` when it is still in place |
| `threads[].quote` | The code, up to 40 lines. `type` is `added`, `removed` or `context` |
| `comments[].author` | `reviewer` or `agent` |
| `comments[].at` | When it was written. `null` for notes of the agent |
| `comments[].sentBefore` | `true` when an earlier review already had this comment |
| `unansweredAgentNotes` | How many notes of the agent got no reply |

## Notes

`--notes <file>` takes a JSON array. An entry is a note on the change, or an answer to an open thread:

```json
[
  { "path": "src/app.js", "line": 30, "endLine": 31, "side": "new", "body": "Is 20% right?" },
  { "body": "A note on the whole change." },
  { "thread": "t1", "body": "Named it TAX_RATE." }
]
```

| Field | Meaning |
| --- | --- |
| `body` | The text. An entry without it is skipped |
| `path`, `line` | Where the note goes. Without `line` it is about the file, without `path` about the whole change |
| `endLine` | Last line of a range |
| `side` | `new` (default), or `old` for a removed line |
| `thread` | The `id` of the thread this answers. The other fields are then ignored |

A field with `null` counts as left out. An entry that fits nowhere is not lost: it is shown as a general note, or on the
whole file when only its lines do not fit, and difficode says so on stderr. A `body` can have 20,000 characters, and the
rest is cut.

## Answers

`--reply <id>=<text>` answers an open thread without a file, for example `--reply t1="Named it TAX_RATE."`. Repeat it for
each thread. It does the same as an entry with `thread` in `--notes`, and both can be used together.

## Cleaning up

`difficode clean` deletes the stored review and the copies of the reviewed files. Run it after
the approved work is committed, or merged when a whole branch was reviewed.

Not earlier: when something changes between the approval and the commit, the next review needs the copies. Without them
it has no "Since last review" and shows the whole change again, and unless threads were open, no file is marked as
viewed. `difficode wait` can no longer print the old review either.

It also closes the open threads of an approved review, on every branch. Until then, they come back in the next review.
Open threads of a review with another verdict are kept, and so is everything that was not sent. The command does nothing
while a review is open, and running it twice does no harm.

## Output and exit codes

The review, and the link with `--detach`, go to stdout. Everything else goes to stderr.

| Code | Meaning |
| --- | --- |
| 0 | The review was printed. With `--detach`: the session is running. With `clean`: nothing is left to delete |
| 1 | There is nothing to review |
| 2 | Wrong usage, or not a git repository |
| 3 | The review is still open: `wait` ran out of time, `clean` deleted nothing, or `stop` got no answer. Run it again later |
| 4 | There is no session, or it ended without a review |
| 70 | An error inside difficode. The details are on stderr |
| 130 | Cancelled with Ctrl+C |

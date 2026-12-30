# difficode and similar tools

Several tools show an agent's changes in the browser. This page says what each one is for, from its own documentation as
of December 2026. Something wrong or out of date? Please
[open an issue](https://github.com/vladleesi/difficode/issues/new/choose).

| | difficode | [difit](https://github.com/yoshiko-pg/difit) | [Crit](https://github.com/tomasz-tomczyk/crit) | [Diffle](https://github.com/moritzwilksch/diffle) |
| --- | --- | --- | --- | --- |
| Made for | reviewing a local change in rounds | viewing any git diff | reviewing plans, diffs and running apps | reading code in depth |
| Runs on | Node 20.12 or newer | Node 21 or newer | its own program | its own program |
| npm packages it needs | none | 19, and what those need | not on npm | only its own program |
| Try it without installing | `npx difficode` | `npx difit` | | `npx @moritzwilksch/diffle` |
| Review ends with a verdict | approved, changes requested or comments only | | yes | |
| Shows only what is new since your last review | yes | | yes | |
| Agent answers inside your threads | in the next round | yes | yes, also live | yes, live |
| GitHub pull requests | | view them, with their threads | sync comments both ways, GitLab too | view them, send comments |
| Go to definition | | | | yes |
| Plans, web pages, drawings | | | yes | |
| Share a review with others | | | yes | as a file |
| License | MIT | MIT | MIT | Apache 2.0 |

An empty field means that the project's README does not mention it.

## Which one fits

- **difficode** if you want to read what your agent changed before it is committed, send one review, and look only at the
  fixes afterwards. It does this one thing, sends nothing anywhere, and has no packages to audit.
- **difit** if you mostly look at commits, pull requests or patches from other tools.
- **Crit** if you review plans and running web pages as well as code, or together with others.
- **Diffle** if you want to jump through definitions and references while you read.

## What difficode leaves out

There is no pull request sync, no language server and no sharing. Each would need accounts, tokens or more programs on
your computer. For a pull request, check out its branch and run `difficode main...HEAD`.

# Set up your agent

Every agent works the same way: it runs `difficode --detach`, gives you the link, and runs `difficode wait`, which prints
your review when you submit it. An agent can learn this from a skill or from a text in `AGENTS.md`.

| | The skill | The text in `AGENTS.md` |
| --- | --- | --- |
| Asks for a review | when you ask, or when it fits | after every change that is ready |
| Applies to | you, or one project | everyone who works on the project |
| Set up with | one command | [one paste](../README.md#teach-your-agent) |

## The skill

```sh
npx skills add vladleesi/difficode
```

It asks which agents to install [the skill](../skills/difficode-review/SKILL.md) for, and puts it into the current project.
Add `-g` to have it in all of them. The skill uses an installed `difficode`, or `npx` when there is none.

The [`skills`](https://github.com/vercel-labs/skills) command needs Node 22.20 and sends anonymous usage data to its
maker unless `DISABLE_TELEMETRY=1` is set. You can also copy the `skills/difficode-review` folder by hand to the place
named below.

## Claude Code

- Ask with `/difficode-review`, or in your own words. By hand, the skill goes to `.claude/skills/`, or `~/.claude/skills/`
  for all projects.
- Claude Code waits for your review in the background, so you can keep talking to it.
- To stop it from asking for permission each time, add this to `.claude/settings.json`:

  ```json
  { "permissions": { "allow": ["Bash(difficode *)"] } }
  ```

## Codex

- Ask with `$difficode-review`, or in your own words. By hand, the skill goes to `.agents/skills/`, or
  `~/.agents/skills/` for all projects.
- Codex runs commands in a sandbox that difficode cannot work in, so it has to ask you to run it outside. To allow this for
  good, install difficode, add this line to `~/.codex/rules/default.rules` and restart Codex:

  ```python
  prefix_rule(pattern = ["difficode"], decision = "allow")
  ```

  Codex calls these [rules](https://developers.openai.com/codex/rules) experimental, so they may change.

## OpenCode

- Ask for a review with difficode in your own words. OpenCode finds the skill in `.agents/skills/` and `.claude/skills/`,
  and in the same folders of your home directory.
- OpenCode stops a command after two minutes unless the agent asks for more. `difficode wait --timeout 110` ends before
  that with code 3, and the agent runs it again.
- If you have OpenCode ask before it runs commands, allow `difficode *`.

## Any other agent

It has to run a command and read what it prints. Paste [the text](../README.md#teach-your-agent) into the file your agent
reads its instructions from. For scripts there is [a documented JSON format](format.md).

## Sandboxes

difficode needs two things that a sandbox often forbids: to write to the git directory, where it keeps your review, and
to open a port on 127.0.0.1, where it shows the page. Without them it stops with code 70 and says which one is missing.

- **Codex:** [the rule above](#codex).
- **Claude Code**, if you turned its sandbox on: name difficode in `~/.claude/settings.json`.

  ```json
  { "sandbox": { "excludedCommands": ["difficode *"] } }
  ```

- **Another computer over SSH:** the link leads to the machine difficode runs on. Forward its port with
  `ssh -L 7433:127.0.0.1:7433 <host>`, and open the link as it is printed.

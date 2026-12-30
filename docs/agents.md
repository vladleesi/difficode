# Set up your agent

Every agent works the same way: it runs `difficode --detach`, gives you the link, and runs `difficode wait`, which prints
your review when you submit it. It learns this from [the text for `AGENTS.md`](../README.md#teach-your-agent). This page
is about the permissions it needs.

## Claude Code

To stop it from asking for permission each time, add this to `.claude/settings.json`:

```json
{ "permissions": { "allow": ["Bash(difficode *)"] } }
```

## Codex

Codex runs commands in a sandbox that difficode cannot work in, so it has to ask you to run it outside. To allow this for
good, install difficode, add this line to `~/.codex/rules/default.rules` and restart Codex:

```python
prefix_rule(pattern = ["difficode"], decision = "allow")
```

Codex calls these [rules](https://developers.openai.com/codex/rules) experimental, so they may change.

## OpenCode

- OpenCode stops a command after two minutes unless the agent asks for more. `difficode wait --timeout 110` ends before
  that with code 3, and the agent runs it again.
- If you have OpenCode ask before it runs commands, allow `difficode *`.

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

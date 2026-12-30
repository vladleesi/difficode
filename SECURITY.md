# Security

difficode shows code that may be private, so its promises are narrow and meant to be checked:

- The review server listens on 127.0.0.1 only. Its link holds a random token and works for one session.
- It sends nothing anywhere: no accounts, no telemetry, no update check.
- It never changes your files, index or history. It writes to `.git/difficode/` only, and `difficode clean` deletes that.
- It has no runtime dependencies. Releases are built and published to npm by
  [GitHub Actions](.github/workflows/ci.yml) with [provenance](https://docs.npmjs.com/generating-provenance-statements).

## Report a problem

Please don't open a public issue for a weakness that could be misused. Use
[Report a vulnerability](https://github.com/vladleesi/difficode/security/advisories/new) instead, which only the
maintainer can read. Say which version and system you use, and how to see the problem.

Fixes go into the latest release. Older versions are not updated.

# Work on difficode

Bug reports with a small diff are the most useful contribution. For a new feature, please
[open an issue](https://github.com/vladleesi/difficode/issues/new/choose) first: difficode stays small on purpose.

## Start

There is no build step and nothing to install for the command itself. You need Node 20.12 or newer and git.

```sh
git clone https://github.com/vladleesi/difficode.git && cd difficode
npm test
scripts/sample-repo.sh /tmp/sample                     # a repository with a change of every kind
(cd /tmp/sample && node "$OLDPWD/bin/difficode.mjs")    # review it with your copy
```

| Folder | What is in it |
| --- | --- |
| `bin`, `src` | The command and its local server |
| `ui` | The review page, plain JavaScript and CSS |
| `skills` | The skill for coding agents |
| `site` | The landing page. `npm run site` serves it on port 8000, with the playground |
| `test`, `e2e` | Tests in Node, and in browsers with Playwright |

## Before a pull request

```sh
npm run coverage                                     # the tests with limits, on Node 24
npm ci && npx playwright install && npm run test:browser
```

- No runtime dependencies. Development ones have exact versions.
- It has to work on macOS, Linux and Windows, in Chrome, Edge, Firefox and Safari. CI checks all of them.
- A change in behavior comes with a test and, if users notice it, a line in [CHANGELOG.md](CHANGELOG.md).
- When the review page looks different, record the video again with `npm run film`. It needs Chrome, ffmpeg and the WebP
  tools. If you don't have them, say so in the pull request.
- The pictures shown when a link is shared are drawn with `npm run share`, which needs Chrome.
- Commit subjects follow [Conventional Commits](https://www.conventionalcommits.org).

## Release

Only the maintainer releases, with a pull request from a branch named after the full
[semantic version](https://semver.org), such as `release-0.2.0`. Raise the version there with
`npm version --no-git-tag-version` and add its notes to the changelog. Once it is merged and the checks pass on `main`,
CI publishes it to [npm](https://www.npmjs.com/package/difficode), the tag, the release and the
[landing page](https://vladleesi.dev/difficode/).

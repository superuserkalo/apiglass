# Contributing

Thank you for helping. Small, focused changes get merged fastest.

## Report a bug

Open an issue with the command you ran, what you expected and what happened. Add the output of `apiglass doctor`.

**Remove credentials before you attach anything.** A `.har` file contains your live login, so never attach one. The spec from `apiglass spec <api>` has no credentials, but it shows the site's paths and field names. A few made-up requests that show the problem are best.

## Suggest a change

For anything larger than a fix, open an issue first and describe the problem you have. That saves you from building something that does not fit. These are out of scope:

- solving CAPTCHAs, spoofing fingerprints or rotating proxies
- a hosted service
- specs or recipes for particular commercial sites

## Set up

```bash
git clone https://github.com/superuserkalo/apiglass
cd apiglass
npm install
npm run check
```

You need Node.js 22.18 or newer. The code runs without a build: `node src/cli.ts help`.

To work on the website, run `npm install && npm run dev` in `site/`.

## Open a pull request

1. Branch from `main`.
2. Add a test that fails without your change.
3. Run `npm run check`.
4. Update `docs/` if behaviour changed, and add a line to `CHANGELOG.md` under "Unreleased".
5. Say in the pull request what you changed, why, and how you tested it. If a coding agent wrote it, say so, and make sure you understand it.

[AGENTS.md](AGENTS.md) has a map of the code and the rules that must hold.

Changes to desktop drivers need a run on the real system. CI drives a small Windows program for you. For macOS, run `APIGLASS_DESKTOP_TESTS=1 npm test` on your own computer.

## Releases

Maintainers update the version and the changelog, then push a tag such as `v0.2.0`. The release workflow tests, builds and attaches the package.

By contributing you agree that your work is released under the [MIT licence](LICENSE) and that you follow the [code of conduct](CODE_OF_CONDUCT.md).

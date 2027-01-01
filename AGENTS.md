# Working on apiglass

apiglass compiles websites and desktop programs into OpenAPI specs, and runs them through one runtime. Read `docs/architecture.md` first.

## Commands

```bash
npm install
npm run check        # lint, types and tests. Run this before every commit
npm test             # tests only
node --test test/compile.test.ts
node src/cli.ts ls   # run the CLI from source, no build needed
npm run bench        # the numbers quoted in the docs
```

Tests use the demo shop in `examples/shop`, a temporary home folder and no network. Two groups depend on the computer:

- `test/browser.test.ts` needs Chrome, and is skipped without it.
- `test/desktop.test.ts` drives real windows. It runs only with `APIGLASS_DESKTOP_TESTS=1`.

## Map

| Path                                   | Job                                                        |
| -------------------------------------- | ---------------------------------------------------------- |
| `src/compile.ts`                       | Recorded traffic to spec, credentials and sample arguments |
| `src/recipe.ts`                        | Recipes and OpenAPI files to spec                          |
| `src/runtime.ts`                       | `call()`, the only way an operation runs                   |
| `src/http.ts`, `src/browser.ts`        | Requests, sessions, browser recording and fallback         |
| `src/exec.ts`, `src/ui.ts`, `drivers/` | Command-line programs and windows                          |
| `src/sandbox.ts`, `src/mcp.ts`         | Code Mode                                                  |
| `src/drift.ts`                         | `check` and `heal`                                         |
| `src/vault.ts`, `src/redact.ts`        | Credentials                                                |
| `site/`                                | The website. It renders `docs/`                            |

## Rules that must hold

1. **No credential leaves the vault.** Not into a spec, log, error, test fixture or tool result. If you add a place where data is shown, pass it through `scrub`.
2. **Everything runs through `call()`.** Do not add another route to a transport. Approval, validation and redaction live there.
3. **The runtime decides what is a write.** Never trust `effect` in an HTTP spec.
4. **Compiling is deterministic and uses no model.**
5. **No evasion.** No CAPTCHA solving, fingerprint spoofing or proxy rotation. Pull requests that add them are closed.
6. **Errors say what to do next.** Throw `ApiglassError` with a `kind`, and a `hint` if someone can act on it.

## Style

- TypeScript that Node runs directly: no enums, no parameter properties, `.ts` in imports.
- Few dependencies. Explain a new one in the pull request.
- Comments explain why, not what.
- Write for people who are busy: short sentences, no marketing words. Update `docs/` in the same pull request as the behaviour.

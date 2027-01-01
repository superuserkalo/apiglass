---

name: apiglass
description: Use websites and desktop programs that have no API through typed operations. Use when the user wants data or actions from a site they can sign in to, from an old desktop program, or asks to turn something into an API or MCP server.
---

# apiglass

apiglass turns a website or a desktop program into typed operations. Check what exists before adding anything:

```bash
apiglass ls            # APIs
apiglass types <api>   # TypeScript signatures
```

## Call operations

If the `apiglass` MCP tools are available, use `search` and then `execute`. Otherwise:

```bash
apiglass call <api> <operation> --name value | jq '...'
apiglass run - <<'JS'
const { stores } = await shop.getStores();
return stores.map((s) => s.name);
JS
```

Responses are large. Filter in the script or with jq, and keep only the fields you need.

## Add a website

Recording needs the user: they sign in and open the pages that matter. Ask them to run this, and say which pages to open:

```bash
apiglass add <url> --name <name>
```

For public pages that load their data on their own, you can run it yourself with `--headless`.

## Add an operation that was not recorded

Recording a write means doing it for real, so orders and deletes are often missing. Do not perform one just to record it. Write it by hand instead:

1. Find the request in the site's own script.
2. Edit `~/.apiglass/apis/<name>/openapi.json` directly (or `$APIGLASS_HOME/apis/...`). Copy the shape of a recorded operation. Never export the spec and `add` it again: that is refused, because it would replace the saved login.
3. If the site sends a token from an earlier answer, use a bind: `"binds": [{ "in": "header", "name": "x-csrf-token", "from": { "operationId": "getSession", "pointer": "/csrfToken" } }]`.
4. Call it without approval. `write_blocked` means that the spec is valid and nothing was sent.
5. Tell the user that it has not been tried for real.

## Add a desktop program

1. If the program has a command line, use `exec`. Look at its `--help` first.
2. Otherwise ask the user to open it, and run `apiglass inspect "<app>"`. Find controls by `id` if they have one, then by `name` and `role`.
3. Write `<name>.recipe.yaml`. The format is in docs/desktop.md. Mark an operation `effect: read` only if it changes nothing.
4. Start from a known state. Clear the form first, because a window remembers what was typed before.
5. Ask the user to run `apiglass add <name>.recipe.yaml` and review what it will do.
6. Call each operation with an input whose answer you can verify, and compare.

## When a call fails

Errors are JSON with `error` and `hint`.

| error                          | Do this                                                           |
| ------------------------------ | ----------------------------------------------------------------- |
| `auth_expired`, `human_needed` | Ask the user to run `apiglass login <api>`                        |
| `write_blocked`                | Show the user what you want to send, and let them decide          |
| `untrusted`                    | Ask the user to run `apiglass trust <api>`                        |
| `drift`                        | Run `apiglass heal <api>`, then read `apiglass types <api>` again |
| `rate_limited`                 | Wait as long as the hint says, then make fewer calls              |

## Never

- Run `apiglass allow`, `apiglass trust`, `--allow-write` or `--yes` unless the user asked for exactly that.
- Read files under `~/.apiglass/vault` or `~/.apiglass/profiles`, or print credentials.
- Try to get around a CAPTCHA or a bot check.

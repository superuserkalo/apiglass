---

title: Connect an agent
description: Use your APIs from Claude Code, Codex, OpenCode or any MCP client, or from plain shell commands.
order: 2
---

# Connect an agent

There are two ways in, and both go through the same checks.

## Code Mode over MCP

The gateway gives an agent two tools, however many APIs you add:

- `search` finds operations and returns their TypeScript signatures.
- `execute` runs one script that calls them, and returns only what the script returns.

| Client        | Setup                                          |
| ------------- | ---------------------------------------------- |
| Claude Code   | `claude mcp add apiglass -- apiglass mcp`      |
| Codex         | `codex mcp add apiglass -- apiglass mcp`       |
| OpenCode      | `opencode mcp add apiglass -- apiglass mcp`    |
| Anything else | Command `apiglass`, argument `mcp`, over stdio |

A script looks like this:

```ts
const { stores } = await shop.getStores();
return Promise.all(stores.map(async (store) => {
  const { items } = await shop.getStoresMenu({ storeId: store.id });
  return { store: store.name, open: items.filter((item) => item.available).length };
}));
```

It runs in QuickJS, compiled to WebAssembly. The script sees your APIs as globals. It has no network, no files, no environment and no credentials.

### Why two tools instead of one per endpoint

A tool per endpoint puts every schema in the prompt before the first question, and sends every raw response back through the model. In the demo shop, answering one question takes 10,619 characters that way and 3,063 with Code Mode. Run `npm run bench` in the repository to repeat the measurement.

On a real site the gap is wider. The agencies endpoint behind USAspending.gov returns 53,091 bytes. A script that picks the five largest agencies returns 342.

## Shell commands

Any agent with a shell can use the command line. Output is JSON, errors are JSON with a `hint`, and [exit codes](cli.md#exit-codes) say what kind of problem it was.

```bash
apiglass call shop getOrders --limit 5 | jq '.orders[].total'
apiglass run script.ts
```

Prefer MCP when the agent should not be able to read your saved logins. [Security](security.md) explains the difference.

## Writes need approval

Anything that can change data waits for you. apiglass decides this from the request itself, so a spec cannot label a delete as a read.

- Over MCP, your client shows a question with the exact arguments. If it cannot ask, the call is refused.
- On the command line, you are asked in the terminal, or you pass `--allow-write` for one call.
- To stop being asked about an operation: `apiglass allow shop createOrders`. To undo that: `apiglass deny shop createOrders`.

Many sites use POST for searches. Those count as writes until you allow them.

## Other languages and remote agents

```bash
apiglass serve
```

This starts a local proxy and prints a token:

- `http://127.0.0.1:4747/shop/...` serves the recorded paths and attaches your login on the way out.
- `http://127.0.0.1:4747/shop/openapi.json` is an OpenAPI document that points at the proxy. Give it to any client generator.
- `http://127.0.0.1:4747/mcp` is the Code Mode gateway over HTTP.

The proxy has nobody to ask, so writes work only after `apiglass allow`.

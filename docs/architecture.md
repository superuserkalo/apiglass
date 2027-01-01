---

title: How it works
description: The compiler, the spec format and the runtime behind apiglass.
order: 8
---

# How it works

apiglass is a small compiler. Different sources become one kind of document, and everything else works from that document.

```text
Sources                      Spec                    Ways to use it
website in a browser   ->                       ->   Code Mode gateway (MCP)
.har recording         ->    OpenAPI 3.1        ->   command line, JSON
desktop recipe         ->    one per API        ->   local HTTP proxy
OpenAPI document       ->                       ->   TypeScript types
```

## Compiling a recording

No model is involved. The same recording always gives the same spec.

1. **Filter.** Keep first-party requests that return JSON or send data. Drop assets and trackers.
2. **Group.** Requests to `/stores/4101/menu` and `/stores/4102/menu` become `/stores/{storeId}/menu`. Words that vary, such as `/menu/soup`, are merged only when the answers have the same shape. GraphQL requests are split by operation name.
3. **Infer.** Combine the samples into a JSON Schema. Only names and types are kept.
4. **Separate.** Move credentials into the vault.
5. **Trace.** If a value was seen in an earlier response, note where. Tokens are then fetched fresh, and the types tell an agent that `storeId` comes from `getStores()`.

## The spec

It is ordinary OpenAPI 3.1, so other tools can read it. Each operation has one extension, `x-apiglass`, which says how to run it:

```json
{
  "operationId": "createOrders",
  "x-apiglass": {
    "transport": "http",
    "effect": "write",
    "seenOn": "https://shop.example/",
    "binds": [
      {
        "in": "header",
        "name": "x-csrf-token",
        "from": { "operationId": "getSession", "pointer": "/csrfToken" }
      }
    ]
  }
}
```

`transport` is `http` for websites, `exec` for programs with a command line and `ui` for windows. You can edit names and summaries. They survive `heal`.

You can also write an operation by hand, for example one that changes data and that you do not want to perform just to record it. Edit the file that `apiglass add` names, in `~/.apiglass/apis/<name>/openapi.json`. Do not export it, change it and add it again: that would be a new API without your login. Operations you write by hand ask for approval like any other.

## Running an operation

The command line, the proxy and the gateway all use one function, `call()` in `src/runtime.ts`. It checks the arguments, asks for approval if the operation writes, runs it, hides credentials in the answer, and compares the shape with the recording. No other path leads to a site or a program.

## Code Mode

Each script gets a new QuickJS instance, compiled to WebAssembly, with limits on memory, time, calls and output. A call leaves the sandbox as three strings (API, operation, arguments) and returns as JSON.

When a script reaches a write that needs approval, it is stopped and the question goes to the user. After approval the script runs again from the top. Calls that had already finished are answered from a journal, so nothing is sent twice.

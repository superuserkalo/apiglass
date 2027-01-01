# apiglass

Turn websites and desktop software into typed APIs your agents can call, without handing over your logins.

[Website](https://apiglass.vercel.app) · [Quick start](docs/quick-start.md) · [Docs](docs) · [Where it stops](docs/limits.md)

[![CI](https://github.com/superuserkalo/apiglass/actions/workflows/ci.yml/badge.svg)](https://github.com/superuserkalo/apiglass/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-black)](LICENSE)

Most web apps already have an API. It is the private one their own pages use. Most old desktop programs have a command line, or a window that a screen reader can operate. apiglass records or describes either one once, and compiles it into an OpenAPI spec that agents, scripts and other tools can use.

```bash
$ apiglass add https://www.usaspending.gov/agency/department-of-agriculture --headless
usaspending: 6 operations

  getReferencesToptierAgencies    GET    /api/v2/references/toptier_agencies
  getAgencyByAgencyId             GET    /api/v2/agency/{agencyId}
  getAgencyAwards                 GET    /api/v2/agency/{agencyId}/awards
  ...

$ apiglass run - <<'JS'
const { results } = await usaspending.getReferencesToptierAgencies();
return results.sort((a, b) => b.obligated_amount - a.obligated_amount).slice(0, 5)
  .map((a) => ({ agency: a.agency_name, obligatedBillions: Math.round(a.obligated_amount / 1e9) }));
JS
```

The endpoint returns 53,091 bytes. The script returns 342. That difference is what stays out of your agent's context.

## Install

You need Node.js 22.18 or newer, and Chrome or Edge to record websites.

```bash
curl -LO https://github.com/superuserkalo/apiglass/releases/latest/download/apiglass.tgz
npm install -g ./apiglass.tgz
```

Then record something and connect your agent:

```bash
apiglass add https://example.com
claude mcp add apiglass -- apiglass mcp
```

Codex, OpenCode and other clients are covered in [Connect an agent](docs/agents.md).

## What you get

**One spec for everything.** Websites, command-line programs and plain windows all become OpenAPI 3.1. No model is involved in compiling, so the same recording always gives the same spec.

**Code Mode instead of a tool per endpoint.** Agents get two tools, `search` and `execute`. They write one script, it runs in a WebAssembly sandbox, and only the result comes back.

**Logins stay with you.** Credentials are encrypted with a key in your system keychain and attached outside the sandbox. They are never in the spec, and are hidden if a site repeats them.

**Writes ask first.** Anything that can change data waits for your approval, with the exact arguments in front of you.

**It deals with the hard part.** Finding the endpoints is easy. Keeping them working is not:

| When                               | apiglass                                                            |
| ---------------------------------- | ------------------------------------------------------------------- |
| The session expires                | Lets the site renew it in your saved browser profile, then retries  |
| A token changes on every request   | Fetches it fresh from where the recording first saw it              |
| A site refuses plain HTTP          | Sends the request from a real page in your own Chrome               |
| A field disappears                 | Tells the caller, together with the data                            |
| A redeploy moves an endpoint       | Finds it again with `apiglass heal`, and tests it before keeping it |
| A CAPTCHA or second factor appears | Stops, and asks you                                                 |

## Where it stops

It does not solve CAPTCHAs, fake browser fingerprints or rotate proxies. It cannot read Citrix windows or pages without any data behind them. Private APIs can change without notice, and calling them may be against a site's terms. Use it for your own accounts and data. [The full list](docs/limits.md).

## Desktop software

```yaml
apiglass: 1
name: stockroom
app:
  windows: { title: Stockroom, exe: 'C:\Stockroom\stockroom.exe' }
operations:
  findParts:
    summary: Search the parts list and return matching rows.
    effect: read
    params: { name: { type: string } }
    ui:
      steps:
        - launch: true
        - set: { id: txtName }
          value: "{name}"
        - click: { id: btnFind }
        - readTable: { id: lstParts }
          as: rows
```

Run `apiglass inspect "<app>"` to see the controls of an open program. [Desktop software](docs/desktop.md) explains recipes for windows and for command lines.

## Similar projects

- [reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) uses a coding agent to write a client in your language. Choose it if you want code to keep and change.
- [Unbrowse](https://github.com/unbrowse-ai/unbrowse) learns routes as your agent browses, and can share them.
- [CLI-Anything](https://github.com/HKUDS/CLI-Anything) builds command lines for open-source desktop applications.
- [apiglass-skill](https://github.com/superuserkalo/apiglass-skill) is our own experiment: the same idea as two text files, with nothing to install. For a single website it may be all you need. Its README compares both.

apiglass differs in three ways: the spec is compiled without a model, one runtime covers websites and desktop programs, and agents reach it through a sandbox that never holds your login.

## Contributing

Bug reports with a small recording or recipe are the most useful thing you can send. Remove credentials first. See [CONTRIBUTING.md](CONTRIBUTING.md), and [AGENTS.md](AGENTS.md) if you work with a coding agent.

Report security problems [privately](https://github.com/superuserkalo/apiglass/security/advisories/new).

## Licence

[MIT](LICENSE)

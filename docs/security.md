---

title: Security
description: Where your logins are kept, what an agent can and cannot reach, and which promises apiglass does not make.
order: 6
---

# Security

Recorded traffic contains live logins, and agents act on text they did not write. These are the rules that follow from that.

## Where logins live

- **Not in the spec.** Cookies, tokens, keys, personal headers and secret body fields are removed before the spec is written. Sample values are not copied into it either. You can commit and share a spec.
- **Encrypted on disk.** Credentials are stored with AES-256-GCM. The key is in the system keychain, so a copied or synced `~/.apiglass` folder is not enough to read them. Without a keychain, as in a container, the key is a private file, and `apiglass doctor` says so.
- **Recordings stay in memory.** A browser recording is never written to disk. If you import a `.har` file, delete it afterwards. It still contains your login.
- **The browser profile** in `~/.apiglass/profiles` keeps you signed in, as any Chrome profile does. `apiglass rm` deletes it.

## What an agent can reach

Through the MCP gateway, an agent gets a sandbox with your APIs and nothing else. Credentials are attached outside the sandbox. If a site repeats a token in its answer, the token is replaced with `[redacted]`.

Credentials belong to the host they were recorded on. If someone edits a spec so that it points at another server, that server receives no login.

**What this does not cover:** an agent with unrestricted shell access runs as you. It can read what you can read, including your keychain and browser profile, and can run `apiglass allow`. If that matters, give the agent the MCP gateway and no shell, or run the agent in a container and connect it to `apiglass serve`.

## Writes

Every call that can change something needs approval. apiglass works this out from the HTTP method and the GraphQL text, not from what the spec says about itself. An approval covers one call with the arguments you were shown. If a script stops to ask, the calls it already made are not sent again.

A GET request counts as a read. A badly designed site may change something on GET, so look at what you recorded.

## Specs from other people

You can share a spec, so apiglass treats one from a file as input from a stranger. Logins are never sent to another server than the one they belong to, a POST counts as a write even if the file calls it a query, and an OpenAPI file cannot contain local commands.

## Recipes run code

A desktop recipe can run any program. apiglass shows the commands and asks before the first run, and asks again if they change. Read a recipe from someone else the way you would read a shell script.

## The proxy

`apiglass serve` listens on your computer only, needs a token on every request, and refuses unexpected `Host` headers so that web pages cannot reach it. Put it behind TLS if you use `--host` to open it to a network.

## Text from websites

A page can contain instructions aimed at an agent. apiglass returns data as data and cannot judge its meaning. Write approval is what limits the damage, so be careful with `allow '*'`.

## Report a problem

Please use [private vulnerability reporting](https://github.com/superuserkalo/apiglass/security/advisories/new), not a public issue.

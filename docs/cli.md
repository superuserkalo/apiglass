---

title: Command reference
description: Every apiglass command, its options and its exit codes.
order: 7
---

# Command reference

## Add an API

| Command                  | What it does                                                      |
| ------------------------ | ----------------------------------------------------------------- |
| `apiglass add <url>`     | Record a website in a browser and compile the traffic             |
| `apiglass add <file>`    | Compile a `.har` recording, a desktop recipe or an OpenAPI 3 file |
| `apiglass inspect <app>` | List the controls in an open desktop window                       |

Options for `add`:

- `--name <name>` sets the name used in code.
- `--headless` loads the page once without a window.
- `--include-host <host>` also keeps calls to this host. By default only the site's own domain is kept.
- `--replace` overwrites an API of the same name that came from another source. Its saved login and permissions are deleted.
- `--yes` approves the commands in a recipe without asking.

Adding the same website again merges the new operations into the existing API.

## Use it

| Command                           | What it does                                           |
| --------------------------------- | ------------------------------------------------------ |
| `apiglass ls [api]`               | List APIs, or the operations of one                    |
| `apiglass types [api]`            | Print TypeScript declarations                          |
| `apiglass spec <api>`             | Print the OpenAPI document                             |
| `apiglass call <api> <operation>` | Make one call and print JSON                           |
| `apiglass run <file>`             | Run a script that can use every API. Use `-` for stdin |
| `apiglass mcp`                    | Start the MCP gateway on stdio                         |
| `apiglass serve`                  | Start the proxy and the MCP gateway on HTTP            |

Pass arguments as `--name value`, or all at once with `--data '{"storeId": 4101}'`. Request bodies go in `body`.

## Keep it working

| Command                        | What it does                                     |
| ------------------------------ | ------------------------------------------------ |
| `apiglass check [api]`         | Run the read operations again and compare shapes |
| `apiglass heal <api>`          | Find operations that moved, and repair the spec  |
| `apiglass login <api>`         | Sign in again in a browser                       |
| `apiglass secret <api> <name>` | Save a header, key or password                   |

## Decide what is allowed

| Command                               | What it does                                     |
| ------------------------------------- | ------------------------------------------------ |
| `apiglass allow <api> <operation...>` | Let write operations run without asking          |
| `apiglass deny <api> <operation...>`  | Ask again                                        |
| `apiglass trust <api>`                | Review and approve the commands in a recipe      |
| `apiglass rm <api>`                   | Delete an API, its login and its browser profile |
| `apiglass doctor`                     | Check this computer's setup                      |

## Exit codes

| Code | Meaning                                                  |
| ---- | -------------------------------------------------------- |
| 0    | It worked                                                |
| 1    | The site, the network or the program failed              |
| 2    | The command or its arguments were wrong                  |
| 3    | A person has to do something: sign in, approve or review |
| 4    | The site or program has changed                          |

When output goes to a file or a pipe, errors are JSON: `{"error": "auth_expired", "message": "...", "hint": "..."}`.

## Environment variables

| Variable                 | Use                                                                   |
| ------------------------ | --------------------------------------------------------------------- |
| `APIGLASS_HOME`          | Where files are kept. Default `~/.apiglass`                           |
| `APIGLASS_BROWSER`       | Path to a Chromium browser, if Chrome and Edge are not found          |
| `APIGLASS_TOKEN`         | Fixed token for `apiglass serve`                                      |
| `APIGLASS_KEYSTORE=file` | Keep the vault key in a file instead of the keychain                  |
| `APIGLASS_SETTLE_MS`     | How long a page must be quiet before `--headless` stops. Default 1500 |

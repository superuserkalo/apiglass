# Changelog

This project uses [semantic versioning](https://semver.org). Before 1.0, minor versions may break things.

## Unreleased

- Treat names that differ only in capitalisation as the same API
- Keep the demo shop running when it gets a request it does not understand

## 0.1.1

- Adding an API under a name that is taken no longer deletes the old one with its login. It is refused, unless you add `--replace`
- Fix `apiglass types`, which printed comments that TypeScript could not read
- New website, with a real recording that plays from the first request to the answer

## 0.1.0

First release.

- Compile websites, HAR files, desktop recipes and OpenAPI documents into one spec format
- Code Mode gateway over MCP, a JSON command line and a local proxy
- Encrypted credential vault with its key in the system keychain
- Approval for writes, and review for recipes that run local commands
- Session renewal, browser fallback, drift checks and repair
- Window control on macOS and Windows

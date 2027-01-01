# Security policy

Report vulnerabilities through [private vulnerability reporting](https://github.com/superuserkalo/apiglass/security/advisories/new). Please do not open a public issue.

Include the version, the steps to reproduce it and what an attacker gains. Use made-up credentials in examples.

This is a small project, so there is no guaranteed response time. Fixes go into the latest release only.

## What counts

- A credential that reaches a spec, a log, an error or an agent
- A script that escapes the sandbox
- A write that runs without approval
- A recipe that runs without review
- A web page that reaches the local proxy
- A spec or a website that makes apiglass send credentials to another site

## What does not

[docs/security.md](docs/security.md) lists the known limits. The main one: an agent with unrestricted shell access runs as you, and apiglass cannot protect your files from it.

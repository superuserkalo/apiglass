---

title: Where it stops
description: What apiglass cannot do, what it refuses to do, and what to use instead.
order: 5
---

# Where it stops

## Private endpoints carry no promise

A site can change its internal API at any time. `check` and `heal` shorten the repair, but they cannot prevent the break. If a site has an official API, use that. `apiglass add openapi.yaml` gives it the same gateway and safeguards.

## CAPTCHAs, second factors and bot walls need a person

apiglass does not solve CAPTCHAs, hide that a browser is automated, fake TLS fingerprints or rotate addresses. When a site asks for a person, it stops and tells you to run `apiglass login`. Some sites will refuse even then, and some sign-in pages, including Google's, may refuse a browser that is being automated.

Sites that sign each request with code in the page cannot be replayed over plain HTTP. The browser fallback sends the same recorded request, so it does not create new signatures either.

## Some pages have no API behind them

If the server builds the page as HTML, there is no data request to record. apiglass can read data that such pages embed for their own scripts, like `__NEXT_DATA__` and JSON-LD. It does not scrape the rest of the HTML.

## Some windows cannot be read

Window control needs an accessibility tree. Citrix and remote desktop sessions show only pixels, so run apiglass inside the remote machine instead. Programs that draw their own controls may expose nothing. `apiglass inspect` shows you in a few seconds.

There is no driver for terminal mainframe sessions, and window control does not work on Linux. Command-line programs work on every system.

## What is not recorded

WebSocket traffic, streamed responses and file uploads. GraphQL requests that carry several operations at once are kept as a single write operation.

## Are you allowed to?

Calling a private API can break a site's terms of service, and in some places the law limits it. Use apiglass for your own accounts and your own data, on software you have the right to automate. Keep the request rate low. Deciding whether a use is allowed is up to you.

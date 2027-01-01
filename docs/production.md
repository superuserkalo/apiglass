---

title: Keeping it working
description: How apiglass handles expired sessions, blocked requests and sites that change.
order: 4
---

# Keeping it working

Finding the endpoints is the easy part. The work starts when the session expires, the site is redeployed or a request is refused. This is what apiglass does in each case.

## The session expires

Cookies that rotate are followed automatically. When a site answers that you are signed out, apiglass opens your saved browser profile without a window, lets the site's own page renew the session, and tries once more. Access tokens that the page refreshes in the background are picked up the same way.

If the site wants a password or a second factor, apiglass stops and says so. Run `apiglass login shop`, sign in as usual, and close the window. The profile is kept, so "remember this device" keeps working.

## A token is needed for each request

When a recording shows that a header came from an earlier response, such as a CSRF token, the spec stores where it came from instead of its value. The token is fetched fresh before every call that needs it.

## Plain HTTP is refused

Some sites reject requests that do not come from a browser. apiglass then sends the same request from a page on that site, in your own Chrome, signed in with your saved profile. It is slower, so plain HTTP is always tried first. Every result says which way it went.

This works for APIs you recorded with `add <url>` or signed in to with `login`, because they have a browser profile.

## The site changes

Every response is compared with the recorded shape. If a field disappears or changes type, the caller is told along with the data.

```bash
apiglass check
```

`check` runs every read operation again and compares shapes. It exits with code 4 when something is broken, so a scheduled job can alert you. It never runs writes.

```bash
apiglass heal shop
```

```text
getStoresMenu: moved
  GET /api/v1/stores/{storeId}/menu
  GET /api/v2/locations/{locationId}/menu
  new arguments: locationId
  arguments gone: storeId
  $.items[].name: field is gone
  $.items[].title: new field
```

`heal` opens the page where the operation was first seen, records it again, and looks for the request with the closest shape. It calls the new endpoint before it keeps the repair, and puts the old one back if that fails. The operation keeps its name. Repaired writes are marked as unverified, because apiglass will not run them to find out.

If the data only appears after clicking around, record those steps again with `apiglass add <url> --name shop`, or pass a recording with `heal shop --har new.har`.

## Too many requests

A script runs at most 6 calls at a time and 200 in total. When a site answers that it wants fewer requests, the error says how long to wait.

## Run it on a schedule

```bash
0 7 * * * apiglass check --json > ~/apiglass-check.json || echo "An API needs attention"
```

Requests come from your own computer and network. apiglass has no proxy pool and does not rotate addresses.

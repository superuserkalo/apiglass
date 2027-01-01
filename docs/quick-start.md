---

title: Quick start
description: Install apiglass, record a website and make your first call.
order: 1
---

# Quick start

You need [Node.js](https://nodejs.org) 22.18 or newer. To record websites you also need Chrome or Edge.

## Install

Download the release and install it:

```bash
curl -LO https://github.com/superuserkalo/apiglass/releases/latest/download/apiglass.tgz
npm install -g ./apiglass.tgz
apiglass doctor
```

`doctor` tells you whether the browser, the keychain and desktop control are ready.

## Record a website

```bash
apiglass add https://example.com
```

A browser window opens. Sign in if you need to, then open the pages that show the data you want. Close the window when you are done. apiglass reads the requests those pages made and turns them into an API:

```text
shop: 6 operations

  getSession     GET    /api/session
  getStores      GET    /api/v1/stores
  getStoresMenu  GET    /api/v1/stores/{storeId}/menu
  getOrders      GET    /api/v1/orders
  storeHours     POST   /graphql/StoreHours
  createOrders   POST   /api/v1/orders              write, asks first
```

It uses a browser profile of its own, so your everyday tabs, history and logins are not touched.

If the page needs no login and loads its data on its own, `--headless` records it without a window.

## Make a call

```bash
apiglass types shop
apiglass call shop getStoresMenu --storeId 4101 | jq '.items[].name'
```

## Give it to your agent

```bash
claude mcp add apiglass -- apiglass mcp
```

Then ask for what you want: "Which dishes are available in every store?" See [Connect an agent](agents.md) for other clients.

## Try it without touching a real site

The repository has a demo shop with a login, rotating tokens and an endpoint that moves:

```bash
git clone https://github.com/superuserkalo/apiglass && cd apiglass && npm install
node examples/shop/server.ts
```

In a second terminal, run `apiglass add http://127.0.0.1:4848 --name shop`. Any name and password will do. Press the order button once, so that the recording also contains a write.

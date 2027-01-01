/** What both designs say. Every number and name here comes from the repository or a real recording. */
export const PROMISE =
  'Record a website or an old desktop program once. Your agents get typed operations to call, and never see your login.';

export const CASES = [
  [
    'The session expires',
    "The site's own page renews it in your saved browser profile, and the call is tried again.",
  ],
  ['A token changes every time', 'It is fetched fresh from the place where the recording first saw it.'],
  ['The site refuses plain HTTP', 'The same request goes out from a real page in your own Chrome.'],
  ['A field disappears', 'Every answer is compared with the recorded shape, and the caller is told.'],
  [
    'The endpoint moves',
    'One command finds it again by the shape of its answers, and tests it before keeping it.',
  ],
  ['A CAPTCHA appears', 'apiglass stops and asks you. It does not try to get around it.'],
] as const;

export const LIMITS = [
  [
    'Private APIs make no promises',
    'A site can change at any time. Repairs are quick, but you will need them. If there is an official API, use it.',
  ],
  ['People are asked, not imitated', 'No CAPTCHA solving, no faked fingerprints, no rotating proxies.'],
  [
    'Some pages have no data behind them',
    'If the server sends finished HTML, there is no request to record.',
  ],
  [
    'Pictures of windows cannot be read',
    'Citrix and remote desktop send only pixels. Run apiglass inside the remote machine.',
  ],
  [
    'Window control needs a desktop',
    'It works on macOS and Windows. Programs with a command line work on Linux too.',
  ],
  [
    'Terms of service still apply',
    'Calling a private API can break them. Use it for your own accounts and data.',
  ],
] as const;

export const QUESTIONS = [
  [
    'Do I need an AI model or a key?',
    'No. Compiling uses no model, and the same recording always gives the same result. You only need an agent if you want one to make the calls.',
  ],
  [
    'Which agents does it work with?',
    'Claude Code, Codex, OpenCode and any other MCP client. Agents with a shell can use the command line instead.',
  ],
  [
    'Does it send anything to you?',
    'No. There is no account, no server and no telemetry. Requests go from your computer straight to the site.',
  ],
  [
    'How is it different from similar tools?',
    'reverse-api-engineer has an agent write you a client, which is better if you want code to keep. Unbrowse learns routes while an agent browses. apiglass compiles without a model, covers desktop software, and keeps your login out of reach.',
  ],
  [
    'Is it finished?',
    'It is a first release, tested on Linux, macOS and Windows. The format may still change before 1.0, and the changelog will say when it does.',
  ],
] as const;

export const SCRIPT = `const { results } = await usaspending.getReferencesToptierAgencies();

return results
  .sort((a, b) => b.obligated_amount - a.obligated_amount)
  .slice(0, 5)
  .map((a) => ({
    agency: a.agency_name,
    obligatedBillions: Math.round(a.obligated_amount / 1e9),
  }));`;

export const RECIPE = `app:
  windows: { title: Stockroom }

operations:
  findParts:
    summary: Search the parts list.
    effect: read
    params:
      name: { type: string }
    ui:
      steps:
        - set: { id: txtName }
          value: "{name}"
        - click: { id: btnFind }
        - readTable: { id: lstParts }
          as: rows`;

/** The three demo programs, with the questions and answers they really give. */
export const SOURCES = [
  {
    name: 'shop',
    kind: 'A website with a login',
    operations: [
      ['getStores', false],
      ['getStoresMenu', false],
      ['getOrders', false],
      ['getSession', false],
      ['storeHours', false],
      ['createOrders', true],
    ],
    used: ['getStores', 'getStoresMenu'],
    question: 'Which dishes can I order now?',
    calls: 4,
    answer: 'All three stores have five dishes available. This is the cheapest in each:',
    rows: [
      ['Harbour Street', 'Grilled sardines', '€3.88'],
      ['Old Market', 'Grilled sardines', '€3.95'],
      ['Station Hall', 'Grilled sardines', '€4.02'],
    ],
  },
  {
    name: 'stockroom',
    kind: 'An old Windows program',
    operations: [
      ['findParts', false],
      ['getVersion', false],
      ['quit', true],
    ],
    used: ['findParts'],
    question: 'How many bolts are left?',
    calls: 1,
    answer: 'There are two kinds of bolt in stock, 495 pieces in total:',
    rows: [
      ['B-100', 'Hex bolt', '420'],
      ['B-220', 'Carriage bolt', '75'],
    ],
  },
  {
    name: 'ledger',
    kind: 'A command-line program',
    operations: [
      ['listInvoices', false],
      ['exportInvoices', false],
      ['whoAmI', false],
    ],
    used: ['listInvoices'],
    question: 'Which invoices are open?',
    calls: 1,
    answer: 'Two invoices are still open, for 503.25 together:',
    rows: [
      ['20992', 'Brightwater Ltd', '88.00'],
      ['20993', 'Cooper Supply', '415.25'],
    ],
  },
] as const;

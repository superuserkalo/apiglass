#!/usr/bin/env node
// Stands in for an old back-office program: no API, no JSON, fixed-width reports meant for a printer.
const rows = [
  ['20991', 'Alder & Sons', '2026-11-03', '1240.50', 'PAID'],
  ['20992', 'Brightwater Ltd', '2026-11-09', '88.00', 'OPEN'],
  ['20993', 'Cooper Supply', '2026-12-01', '415.25', 'OPEN'],
];
const [command, ...rest] = process.argv.slice(2);
const option = (name) => {
  const i = rest.indexOf(name);
  return i < 0 ? undefined : rest[i + 1];
};

if (command === 'report') {
  const status = option('--status');
  console.log('INVOICE   CUSTOMER            DATE        AMOUNT     STATUS');
  console.log('-'.repeat(60));
  for (const [id, customer, date, amount, state] of rows.filter((r) => !status || r[4] === status)) {
    console.log(`${id.padEnd(10) + customer.padEnd(20) + date.padEnd(12) + amount.padStart(9)}  ${state}`);
  }
} else if (command === 'export') {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(
    option('--out'),
    `invoice;customer;amount\n${rows.map((r) => `${r[0]};"${r[1]}";${r[3]}`).join('\n')}\n`,
  );
} else if (command === 'whoami') {
  if (!process.env.LEDGER_PASSWORD) {
    console.error('no password');
    process.exit(3);
  }
  console.log(JSON.stringify({ signedIn: true, echoed: process.env.LEDGER_PASSWORD }));
} else if (command === 'crash') {
  console.error(`login failed for password ${process.env.LEDGER_PASSWORD}`);
  process.exit(1);
} else {
  console.error(`unknown command ${command}`);
  process.exit(2);
}

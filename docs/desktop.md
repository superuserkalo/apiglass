---

title: Desktop software
description: Turn a program with no API into typed operations, through its command line or its window.
order: 3
---

# Desktop software

Old programs rarely have an API, but they nearly always have one of two things: a command line, or a window that a screen reader can use. A recipe describes either one in a short YAML file. After `apiglass add`, agents cannot tell it from a website.

## Programs with a command line

```yaml
apiglass: 1
name: ledger
operations:
  listInvoices:
    summary: List invoices, optionally only those with one status.
    effect: read
    params:
      status: { type: string, enum: [OPEN, PAID], optional: true }
    exec:
      command: ledger.exe
      args: [report, --status, "{status}"]
      output:
        skip: 2
        fixed:
          invoice: [0, 10]
          customer: [10, 30]
          amount: [42, 51]
```

`output` turns what the program prints into data:

| Value                               | Use it for                                   |
| ----------------------------------- | -------------------------------------------- |
| `json`, `text`, `lines`             | Programs that already print something simple |
| `csv`                               | CSV with any common delimiter                |
| `fixed: { name: [start, end] }`     | Reports with columns, made for a printer     |
| `regex: "(?<name>...)"`             | Everything else that is text                 |
| `file: "{$tmp}/out.csv"`, `as: csv` | Programs that can only export to a file      |

Set `encoding: windows-1252` for programs that predate UTF-8. Arguments are passed directly, never through a shell, and a value cannot turn itself into an option.

## Programs with only a window

Open the program and list its controls:

```bash
apiglass inspect Calculator
```

```text
window name="Calculator" id="main"
  button name="7" id="Seven"
  button name="Multiply" id="Multiply"
  button name="Equals" id="Equals"
```

Then write the steps a person would take:

```yaml
apiglass: 1
name: stockroom
app:
  windows: { title: Stockroom, exe: 'C:\Stockroom\stockroom.exe' }
operations:
  findParts:
    summary: Search the parts list and return matching rows.
    effect: read
    params:
      name: { type: string }
    ui:
      steps:
        - launch: true
        - set: { id: txtName }
          value: "{name}"
        - click: { id: btnFind }
        - readTable: { id: lstParts }
          as: rows
```

| Step                        | What it does                        |
| --------------------------- | ----------------------------------- |
| `launch: true`              | Start the program if it is not open |
| `menu: [File, Export]`      | Choose a menu item                  |
| `click: { id, name, role }` | Press a control                     |
| `set: { ... }`, `value:`    | Type into a field                   |
| `keys: ctrl+s`              | Press keys                          |
| `wait: { ... }`             | Wait for a control to appear        |
| `read: { ... }`, `as:`      | Read one control                    |
| `readTable: { ... }`, `as:` | Read a grid as rows                 |

Controls are found by id, name and role, not by position, so moving or resizing the window changes nothing. On macOS, use `app: { mac: "App Name" }`. Your terminal needs permission under System Settings, Privacy & Security, Accessibility.

Window operations run one at a time and use the real screen. Give them a computer or a virtual machine that nobody is typing on.

Check the first answers by hand. A window keeps its state between runs, so start each operation from a known point, for example by clearing the form.

## Passwords

Write `"{$secret.LEDGER_PASSWORD}"` in `env`, `args` or `value`, then run `apiglass secret ledger LEDGER_PASSWORD`. The value goes into the vault, not the recipe.

## Review before the first run

A recipe runs commands on your computer. `apiglass add` lists every one and asks. If the file changes later, add it again with `--replace`, and apiglass asks again.

## Let an agent write the recipe

The repository includes a [skill](https://github.com/superuserkalo/apiglass/blob/main/skills/apiglass/SKILL.md) that teaches an agent to inspect a program, write a recipe and test it.

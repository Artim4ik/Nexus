# Contributing to NEXUS

NEXUS is an experimental project. Read the [README](README.md), its [status section](README.md#status), and [feature boundaries](docs/STATUS.md) before starting. Small fixes, documentation improvements, and reproducible bug reports are welcome. Discuss broad changes in an issue before implementing them.

## Development setup

Use Node.js 22 or newer and pnpm 12.15.0, as declared in the root `package.json`. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

The collaboration hub needs PostgreSQL and its own configuration; follow the README and [two-PC guide](docs/TWO-PC-GUIDE.md). Keep real credentials, local databases, exported conversations, and personal project files out of commits and issue attachments.

## Checks

Run checks for the component you changed. For the Luau analyzer:

```sh
pnpm --filter @nexus/luau-analyzer test
pnpm --filter @nexus/luau-analyzer typecheck
```

Workspace checks are available with:

```sh
pnpm test
pnpm typecheck
```

The repository documents known failures. Report the exact commands, results, environment, and any failures that remain. Fixture tests do not establish behavior with a real provider, Roblox Studio instance, or second physical device. State separately which integrations you actually exercised.

## Pull requests and bug reports

Keep changes focused. Explain the problem, the resulting behavior, and how you checked it. Include a small reproduction for a bug and a regression test when it protects meaningful behavior.

For bug reports, provide the commit or version, operating system, reproduction steps, expected behavior, and relevant sanitized logs. Remove tokens, account details, personal paths, and private content before posting.

Contribute only material you have the right to contribute. Preserve third-party license and copyright notices. Project-owned code is distributed under the [MIT License](LICENSE).


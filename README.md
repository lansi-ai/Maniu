# Maniu · 慢牛

English | [中文](README.zh.md)

Maniu is an AI-native product delivery workbench for small teams. You describe a requirement, the agent drafts a specification and a signed contract, a prototype studio renders the pages it will build, and every task closes with binding evidence and a recorded session log — so the work is visible while it happens and auditable after it ships.

## Why Maniu

- **Design and delivery in one place.** Requirements, prototypes, tasks, execution history, talent roles, and a shared resource library live in one desktop app instead of five browser tabs and a chat window.
- **Prototypes you can hand to a client.** The studio renders real pages on an infinite canvas, refines them in place while you refine requirements, and pushes the current page to a phone by QR code — over the local network or a cloud link — without rescanning after each change.
- **The agent cannot overstep.** The model only sees the tools its task state and role allow; contract signing is a human command that never enters the model tool surface.
- **Your design system compounds.** Point the agent at a frontend source directory or drop screenshots and it distills a design system, a page template, or both directly into the resource library.
- **Works offline, upgrades with the cloud.** Built-in resources and local sessions keep the workbench usable without an account; signing in to Maniu Cloud adds model routing, quotas, published resources, and shareable preview links.

## What you can do

| Surface | What it gives you |
|---|---|
| **Dashboard** | Start from a requirement or a prototype; the first screen is the project's front door, not a chat box. |
| **Requirements** | Version every requirement, land changes as proposals, and compare a proposal against the current body before a human approves or rejects it. |
| **Prototype studio** | Multi-page templates on an infinite canvas with real device frames. Refine any page in place, pick elements with `Alt + click`, step out to parent containers with `Alt + ↑ / ↓`, and see exactly which targets the running turn is editing. |
| **Phone preview** | Scan a QR code to open the current prototype on a real phone, over the LAN or a cloud short link; edits hot-sync within seconds, and stopping the preview destroys the link. |
| **Tasks** | A five-state flow — drafting, contracted, implementing, verifying, closed — where tool access follows the state and closing requires a contract and evidence. |
| **Execution history** | Replay what each session did: turns, tool calls, failures, and the evidence each task left behind. |
| **Resource library** | Design systems, page patterns, and prototype templates, built in or published from the cloud, with AI distillation into new entries. |
| **Talent pool and office** | Project-defined roles with assignment rules and signals, plus the resident scheduling sessions that keep the flow moving. |
| **Settings** | Accounts and quota, cloud model catalogs, appearance, language, and chat typography. |

## How it works

Product data lives in `.spec`: specification entries, the task state machine, tasks, contracts, and evidence, all as YAML in the working repository. The kernel reads it, decides which tools the model may call, and keeps the human-only commands — contract signing, task binding, approval — outside the model's reach. The desktop host runs the windows, the prototype studio, and the phone preview service; the client is the workbench itself.

The development ledger for building Maniu is `docs/tasks.yaml`, which is separate from the product's own `.spec` data in a customer repository.

## Quick start

Requirements are Node `>=24.9.0` and pnpm.

```sh
pnpm install
pnpm run build:artifacts
maniu\启动Maniu.cmd
```

The launcher stops previous instances of this checkout, reuses the current build, starts the desktop app, and prints the tokenized address when it is ready. It injects `MANIU_CLOUD_BASE_URL` into the web and desktop processes; point it at your Maniu Cloud deployment (for example `https://<host>/v1`) when you are not using the configured default. After a source change, rebuild only the affected layer with `maniu\scripts\rebuild.cmd` (`client`, `kernel`, `desktop`, `profile`, or `all`) and restart or refresh as its output suggests.

The full procedure — repository-local `DSH_HOME`, linking `@maniu/*` into the profile, model credentials, readiness checks, and the Web UI debugging entry `pnpm dsh web --patch maniu/cordis.patch.yml` — is in [RUN.md](maniu/RUN.md). Read the [safety notice](SAFETY.md) before running the harness.

Root commands: `pnpm run build` builds every artifact and runs the aggregate checks, `pnpm run build:check` runs the checks alone, and `pnpm run typecheck`, `pnpm run lint`, `pnpm exec vitest run packages/maniu`, and `pnpm exec tsx scripts/run-gates.ts doc-quick` (compared item by item against the recorded baseline) are the completion gates.

## Repository layout

| Path | Purpose |
|---|---|
| `packages/maniu/kernel/` | Host plugin: specification and task tools, task-state tool surface, `.spec` resolution, human commands for contracts and evidence, and the cloud client for accounts, models, resources, and temporary previews. |
| `packages/maniu/client/` | The workbench UI: dashboard, requirements, prototypes, tasks, execution history, office, talent pool, resource library, projects, settings, the prototype studio, the phone-preview popover, and the AI distillation modal. |
| `packages/maniu/desktop/` | Electron host: windows and preload bridges, in-place prototype hot patching, the LAN mobile-preview server, the read-only source scanner, packaging, and the profile materializer. |
| `maniu/` | Assembly layer: patch layer, desktop profile, launchers, layered rebuild scripts, upstream baseline and contact-surface records, and the pitfalls notebook. |
| `docs/` | Governance and product documents, including [PROJECT-RULES.md](docs/PROJECT-RULES.md) (Chinese authority: `docs/PROJECT-RULES.zh.md`), [tasks.yaml](docs/tasks.yaml), `active-context.md` (legacy snapshot), and `desktop-release.md` (Chinese authority: `docs/desktop-release.zh.md`). |
| `.spec/` | Product example data: specification entries, demo tasks, and evidence. Product data, not the development ledger. |
| `packages/` and `apps/` | Upstream DeepSeek Harness component packages and the application shell. |

## Relationship to upstream

Maniu is a desktop second-development build of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), tracked at upstream `0.2.2-alpha.2` (2026-10-30); the baseline commit, branch rules, and upgrade drill are in [UPSTREAM-BASELINE.md](maniu/UPSTREAM-BASELINE.md). Changes stay in the assembly layer and the plugin layer (`packages/maniu/*`); the few upstream files that cannot be avoided are registered in [contact-surface.txt](maniu/contact-surface.txt) before landing.

## Platform and release status

The desktop targets are Windows x64 and macOS arm64 and x64; Windows installs per user without elevation. Data and log directories, versioning, and channels are defined in `docs/desktop-release.md` (Chinese authority: `docs/desktop-release.zh.md`).

Every first-phase build is an unsigned internal test artifact. Windows shows an unknown-publisher SmartScreen warning; macOS uses an ad-hoc signature and Gatekeeper blocks the first launch until the user allows it. Automatic updates are not implemented: do not present any build as publicly distributable or notarized. Development and verification use the repository-local `DSH_HOME` and Electron userData directories, never the installed app's data or the registry.

## License

Maniu is distributed under the [MIT](LICENSE) license. Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); upstream copyright and license notices are retained.

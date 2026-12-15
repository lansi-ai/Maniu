# AI role prompts (ai)

English | [中文](README.zh.md)

## Responsibility

Holds startup prompts and collaboration entry points for Maniu AI roles, answering what a role owns, its reading order, and how it starts work and reports back.

## Scope and exclusions

- Include: role duties, reading order, operating method, and dispatch / report format.
- Exclude: hard project red lines, directory constraints, gates, and their exceptions (all owned by [PROJECT-RULES.md](../../../docs/PROJECT-RULES.md)); task status (owned by [tasks.yaml](../../../docs/tasks.yaml)); product design or module contract bodies.

## Documentation index

| Document | Purpose | Authority / status |
|---|---|---|
| [supervisor-prompt.md](supervisor-prompt.md) | Main supervisor window startup prompt: scheduling, acceptance, closeout, dispatch path | Formal document; must not override project rules or lower gates |
| [design-window-prompt.md](design-window-prompt.md) | Product design / root-cause diagnosis / work-order window startup prompt | Formal document; must not modify engineering source or override project rules |

## When to read

- Read `supervisor-prompt.md` first when starting as the main supervisor window.
- Read `design-window-prompt.md` first when starting as the product design, root-cause diagnosis, or work-order window.

## Maintenance rules

- Prompts describe only role duties, reading order, and operating method; they never declare independent override, relaxation, or skipping of project rules and gates. Speed optimizations follow the project rule gate tiers and fast lanes.
- Use repository-relative paths in prompts; never include machine-absolute paths or credentials.
- Adding, updating, or migrating a prompt requires updating this README and the [global documentation map](../README.md) in the same change.

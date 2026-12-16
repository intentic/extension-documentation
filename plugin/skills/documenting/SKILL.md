---
name: documenting
description: The workspace's documentation conventions: a package's page is its own README.md, plain-language house style, computed figures, README updated in the same commit that invalidated it. Use when editing a package README or docs/architecture/, and unasked when a change alters what a package is for or how it fits.
---

# Documenting a repository

**A package's document is its own `README.md`.** It sits next to the code it describes, so the diff that
invalidates it and the diff that fixes it are the same diff. Only the repository-level map lives apart:

```
_deploy/graph/
├── README.md      the package's page — the one authored document        (authored)
├── package.json
└── src/

docs/architecture/
├── repo.json      the map: components, glossary, reading order          (authored)
├── repo.md        the repository's own page, plain language + figures   (authored)
├── repo.html      optional: the Overview's interactive map, drawn       (authored)
│                  above repo.md. See "The interactive page" below.
├── <topic>.md     cross-cutting pages; check indexes which packages     (authored)
│                  each one mentions
└── index.json     one-liners, anchors, facts, staleness, topics — GENERATED
                   by `intentic-docs check`. Never write this by hand.
```

There is no per-package JSON sidecar. Everything the app needs to *read* rather than render: the one-liner, the
anchors, the size and neighbour facts, whether the page is stale: is derived from the README and from git.

`intentic-docs` is on your PATH:

```sh
intentic-docs facts               # packages, dependency edges, sizes, revisions
intentic-docs validate            # every package has a README, every anchor resolves, repo.html is sealed
intentic-docs check --write       # rewrite index.json (staleness, orphans, facts, topics, layered insides)
```

Run from inside a repository, these work on that repository's own documents. `--repo` names another one: a
repository under the workspace root (`--repo intentic`, from anywhere), or `.` or a path for the repository that
directory is in. `--from staging` reads the draft a generation run stages for the owner to review instead; the
tool defaults to it only inside a generation run's own conversation. `validate` and `check --write` end by naming
the repository and the tree they read.

## The rule that matters most

**If your change alters what a package is for, how it relates to its neighbours, or which files a newcomer
should read: update that package's README in the same commit.**

This is the whole anti-rot mechanism. A staleness checker can only tell someone later that a page is probably
wrong; the commit that made it wrong is the only moment when fixing it is cheap and the reason is still in
someone's head. You are usually that someone.

What does *not* need a documentation edit: renaming a local, adding a test, fixing a bug the page never
described, changing an implementation detail it deliberately does not mention. A README here explains shape and
intent, so it should survive most edits untouched. If every change forces one, the page is too detailed: that is
a signal to cut it back, not to update it more diligently.

There is nothing to bump when you edit one. Staleness is derived: `intentic-docs check` compares the last commit
that touched the package against the last commit that touched its README, so editing the README in the same
commit *is* the update. Run `intentic-docs check --write` afterwards so the index agrees.

## The shape of a package README

Two things are required, because the tool reads them:

**An `# H1` and one lead sentence.** The first paragraph after the heading becomes the package's one-liner:
in the documentation view's package list, in the workspace tree's row tooltip, everywhere the package is named
without being opened. Write one sentence that says what the thing *is*. Not a paragraph, and not a restatement
of the title.

```md
# @intentic/graph

The shape of "what should exist" — the deployment engine's core data structure.
```

**A `## Key files` section**, three to six entries, each a markdown link and a reason:

```md
## Key files

- [src/types.ts](src/types.ts) — the IR types (`DesiredStateGraph`, `RawNode`, `Ref`).
- [src/compile.ts](src/compile.ts) — `compile`: RawNode map → validated graph.
```

Paths are **package-relative**, so the links work on GitHub and in the file tree alike, and they **must exist**:
`intentic-docs validate` fails on one that does not. A dead anchor is the clearest possible evidence that a page
is out of date. Keep them pointed at files whose *purpose* is stable, not at whichever file you read last.

Everything else is free-form. `## Responsibilities`, `## How it fits` and `## Conventions & gotchas` are the
common spine and a good default, but a package with a genuinely different story should tell it its own way.

## House style

Write for a capable engineer who has never opened this repository and has twenty minutes. They want to know what
is here, how the pieces relate, and where to start.

- **Not an API reference.** No lists of exports, signatures or options: the source already has them, and
  repeating them produces a page that is long, stale within a week, and unread.
- **Plain language.** Short sentences. Expand an acronym the first time. Prefer the plain word.
- **Say what is surprising, and why.** That sentence is usually the most valuable one on the page.
- **Give reasons where they exist**, and where you cannot find one, describe what the code does rather than
  inventing a rationale.
- **One screen per package.** Length is a budget, not a target.
- **Use the repo's own vocabulary**: `repo.json`'s glossary is there so every page means the same thing by the
  same word. Add a term to it rather than coining a synonym on one page.

## Figures

**Do not write figures for facts.** Sizes, file counts, whether a package has tests, and which packages it
depends on are computed by `intentic-docs` and drawn by the app above your prose. Hand-writing them produces
numbers that are wrong within a week and a diff nobody can read: and they were the single largest source of rot
in the previous system.

Write a figure only when it explains something the dependency graph cannot: a request's path through the system,
a state machine, an ordering. Then it goes inline, at the sentence it illustrates, as a fenced block whose
language names the kind. The body is JSON; a fence that does not parse renders as a plain code block, so keep it
valid.

````
```dag
{ "title": "How a turn reaches the model", "direction": "LR",
  "nodes": [{ "id": "web", "label": "Browser app", "note": "Vue", "accent": "1" },
            { "id": "daemon", "label": "Sandbox daemon", "note": "one per box", "accent": "2" }],
  "edges": [{ "from": "web", "to": "daemon" }] }
```
````

- `direction` is `"LR"` (default) or `"TB"`. Edges carry no labels, use `"dashed": true` for a weaker or
  dev-only relationship.
- `accent` is `"1"`–`"5"` or `"neutral"`, and belongs to a **component**: reuse the slot `repo.json` gave that
  component, so the diagrams across the repository agree with each other.
- Do not narrate a figure in prose as well as drawing it. Say the thing the figure cannot: what to notice in it.

`bars` and `stats` fences still render, and `repo.md` uses them for repository-wide measures the package graph
does not hold. In a package README they are almost always a fact the tool already computes.

A `mermaid` fence renders as a diagram too: the app draws it in the same palette as the figures above, so a
page that arrived with one (or a repository that writes its diagrams that way) reads correctly and nothing has
to be converted. For a figure you are WRITING here, prefer `dag`: it is data the app lays out, so it cannot
drift into a hand-positioned picture, and it looks the same on every page in the set.

## The interactive page

A repository may add one `docs/architecture/repo.html`: a map a reader explores (zoom into a component, follow
what uses what, jump to a package's page). The documentation view draws it first on the repository's Overview,
across the full width, with `repo.md` below it. It is a view over the facts, not a second document: `repo.md` still
says what the repository is, and package pages stay READMEs. Write one only when the map needs to move.

It runs sealed: a frame with no origin of its own, and a content policy that refuses every network load. So:

- **Self-contained.** Every script, style, picture and font is inline or a `data:` URI. No CDN, no `<link>` to a
  file beside it, no `fetch`. `intentic-docs validate` names each load it finds, and `check --write` exits 1 while
  there is one.
- **No facts in the file.** Read them from `window.intenticDocs.data`, which is there before your first script
  runs. The page is the drawing code; inlined data makes a diff nobody can review, goes stale with the next
  commit, and pushes the file past the **256 KB** budget the tool enforces.
- **Wear the app's look through CSS variables.** `:root` carries the app's theme as `--background`,
  `--foreground`, `--card`, `--muted`, `--primary`, `--accent` (each with a `-foreground`), `--border`, `--input`,
  `--ring`, `--success`, `--warning`, `--danger`, `--info`, `--chart-1` to `--chart-5`, `--code-background`,
  `--radius`, `--font-sans` and `--font-mono`, and they change in place when the owner switches between light and
  dark. Style with `var(--…)` and never hard-code a colour; leave the page background transparent.

What the page gets:

```js
const docs = window.intenticDocs;
docs.data.repo           // the repository's name
docs.data.repoDoc        // repo.json: { components, glossary, reading, provenance }, or undefined
docs.data.index          // index.json: { entries, edges, orphans, undocumented, generatedAt }, or undefined
                         //   entries[i]: { dir, name?, component?, oneLiner, loc, files, hasTests, stale, behind,
                         //                 anchors: [{ path, what }], inside? }
                         //   edges[i]:   { from, to, dev }
docs.data.topics         // [{ file, title, oneLiner, packages: [{ dir, mentions }] }]
docs.data.state          // what setState last kept, after a reload or from a shared link
docs.onData((data) => …) // the set changed (a new index, a publish): draw again; returns an unsubscribe
docs.onTheme((theme) => …) // { appearance, variables }, for what CSS cannot reach (a canvas)
docs.openDoc(dir)        // open a package's page; Back returns to the map
docs.openOverview()
docs.openFile(path)      // a repository-relative file or folder, opened in the Workspace
docs.setState(value)     // remember the view (JSON, up to 2000 characters) in the URL; null clears it
docs.setHeight(px)       // only to fix a height: the frame already follows the page's own
```

`inside` is on the entry of a package with a `layers.json`: `{ layers: [{ name, about }], units: [{ id, layer, loc,
files, entries: [{ file, count }] }], imports: [[from, to, count]], packages: [[from, to, count]] }`, where a unit is
an area of the package's source, `imports` counts the imports between areas and `packages` those of other packages,
with `to` the package's dir. The two edge lists are triples to keep the index small.

Plain links work without the bridge: `#id` scrolls, an `https://` link opens a tab, and a relative link opens that
file in the Workspace, resolved from `docs/architecture/`. Opening anything works only in answer to a click or key
press in the page; a page cannot move its reader on its own.

## The reader test

A page reads fine to the person who wrote it, because they know what it leaves out. Before publishing a page
that matters (a repo map, a README somebody will onboard from, a decision doc), test it on a reader who does
not: predict five to ten questions someone would bring to this document ("where do I start to change X?",
"why is Y not done the obvious way?"), then spawn a child agent (`agents spawn`) with ONLY the document's
text and those questions, and ask it to answer each, to name what was ambiguous, and to list what the page
assumed a reader already knows. What it gets wrong or cannot answer is the page's gap, not the reader's;
fix those sections and test again. When a fresh reader answers the questions correctly and surfaces no new
assumptions, the page is done. Contradictions between two pages of a set show up the same way: hand both to
the reader and ask where they disagree.

## When you are generating a whole set

The map comes first and is one job: `repo.json` + `repo.md`, deciding the components, the glossary and the
reading order. Only then are packages documented, one at a time, each using the map's vocabulary and its
component's accent. Writing package pages before the map exists is how a set ends up with a different vocabulary
per page and no map at all.

A generation run writes into `.intentic/config/docs/<repo>/` first (the same tails, staged) for the owner to review,
and publishing copies each tail into place (`<pkg>/README.md`, `docs/architecture/repo.md`). Editing an
already-published page as part of a code change is different: edit it in place, in the repo, in your own commit.

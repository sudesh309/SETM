# SETM — Systems Engineering Traceability Manager

A standalone tool for **chief engineers, work package leaders and systems
engineers** to plan, link and visualise the systems engineering work on an
aerospace programme.

It answers, for every piece of SE work, the five questions a chief engineer
actually asks at a review:

| Question | Recorded as |
|---|---|
| **Who** is doing it | `Person —is responsible for→ Activity`, plus accountable and consulted |
| **When** will it land | `Activity —delivers at→ Milestone` — **programme gates, never dates** |
| **Why** does it exist | `Activity —supports→ Objective`, `mitigates→ Risk`, `verifies→ Requirement` |
| **How** is it done | `Activity —implements process→ SE process`, `governed by→ Business process`, `uses method→ Method`, `uses tool→ Tool` |
| **What** does it produce | `Activity —produces→ Deliverable`, `applies to→ System element` |

Every element and every relation also carries a **weight** — low, medium or
high, defaulting to high — so the graph can say what actually matters, not just
what exists.

Because those links are a graph and not a spreadsheet column, the tool can tell
you what a schedule slip actually breaks, which objectives nobody is working
towards, which engineer is carrying four commitments into the same gate, and
which unqualified tool is producing certification evidence.

## Why milestones instead of dates

Dates in an SE plan are stale the week after they are written, and re-baselining
a date-driven plan is most of the reason these plans get abandoned. SETM records
commitment to a **gate** (SRR, PDR, CDR, TRR, QR …). When the programme schedule
moves, the plan is still correct — only the gate's date changed, and that lives
in the scheduling tool where it belongs.

---

## Quick start

Clone the repo, then install it in place (still no required dependencies --
this only registers the `setm` command):

```bash
git clone <this repo>
cd SETM                   # the folder containing pyproject.toml, NOT the setm/ subfolder
pip install -e .          # core: standard library only
pip install -e '.[all]'   # optional: YAML ontologies, Google, rdflib, ASGI

setm demo                 # build the worked example
setm serve --open
```

Then open <http://127.0.0.1:8765>. It starts on the **start page** with nothing open: create a
project, open one from the list (the demo is there), or load a worked example or a file as a
new project. `setm serve ./data/project.json` skips the start page and opens that project straight
away.

A project opens on **Home**. A new one shows the next steps; once there is something to measure it
adds the health score, what is below target, gate readiness and the top risks. Everything else is
in the menu on the left, and the project name at the top leads to its details and to other
projects.

**Windows note:** if `setm` isn't found after install, use `python -m setm` in
its place -- but do this *after* `pip install -e .`, not instead of it. Without
an install, `python -m setm ...` only works when your current directory is
the repo root (the one with `pyproject.toml`), and on a case-insensitive
filesystem it is easy to `cd` one folder too far, into `setm/` itself, where
`No module named setm` is the result. Installing removes that trap entirely:
both `setm` and `python -m setm` then work from anywhere.

**Pulled a change but don't see it?** Run `setm info` and check the `code` line at the top: it
should point at this checkout. If it points into a `site-packages` copy instead, `setm info` says
so directly -- `git pull` in a checkout never reaches an installed copy elsewhere. Reinstall with
`pip install -e .` from the checkout, then hard-refresh the browser tab (the app is served fresh
per request, but the browser may still be holding an old cached copy of the JS).

The demo is a Phase B satellite payload programme: 4 objectives, 5 gates,
4 work packages, 13 activities, a 7-tool engineering chain, requirements, risks
and processes, all linked.

A second worked example ships too: a complex in-service aircraft modification
programme (obsolescence redesign and a performance retrofit, sharing an
architecture baseline of OAD/OPD/OSD deliverables and a real system-element
breakdown). Build it with:

```bash
setm demo --example modification --force        # replaces the demo above (same file on the start page)
setm demo --example modification json:./data/modification.json   # or keep both side by side
```

`--force` is needed because `setm demo` above already wrote the default project file, and
`setm demo` never overwrites one silently. Without it you get
`already holds data. Re-run with --force to overwrite.` — that is the guard talking, not a
missing flag.

You can also import the ready-made file directly:

```bash
setm import examples/modification-programme.json
```

or load it without leaving the browser: on the start page, pick it under **Or start from
something** and it opens as a project of its own — nothing you have is replaced. **Import file…** beside it does the same for
any JSON graph SETM has exported. To read a file *into* the open project instead (replacing or
merging), use the "Import into this project" card in **Settings**.

### Where the graph lives

The default is a **local JSON file** — no credentials, no network, no setup, so
the tool works the moment it is unpacked. Everything else is one flag away, and
`setm convert` moves a graph between any two backends.

When the project is real, move it to **GitLab**, where each save becomes a
reviewable commit under the configuration management the organisation already
runs:

```bash
export SETM_GITLAB_TOKEN=glpat-...             # scope: api
setm init  gitlab:my-group/my-project --name "HALO-2"
setm serve gitlab:my-group/my-project
```

The project may be left out entirely — SETM resolves it from
`SETM_GITLAB_PROJECT`, or from the `origin` remote of the checkout you are
standing in, so `setm serve gitlab:` inside a repository usually just works.
Concurrent edits are safe: a save carries the commit the graph was read at, so
GitLab rejects a write that would clobber a colleague's, and SETM tells you to
reload rather than silently winning.

## What you get

**A menu that follows your project** — Home, then one list per element type under the question it
answers: **Why · What · How · Who · When**. Each shows how many there are, and a dot where links
that matter are missing. Below them are Trace, Reports and Setup. A type you add yourself appears
by itself. **Search** at the top (or `/`) finds anything by name, ID or content.

**Lists** — where the work happens, mostly without a dialog:

- **Add** by typing a name and pressing Enter, then the next one. *With details…* opens the form.
- **Change** a name (✎ or F2) or a status in the row. Sort by any column, filter, or show only the
  rows with missing links.
- **Missing links** are flagged only where a KPI counts them — an objective without supporting
  work, a requirement nobody verifies, an activity without an owner, a milestone or a process, a
  risk nobody mitigates. Clicking one opens the link dialog, already filled in.
- **Click a row** for its details: links grouped by question, what is missing, every field, what
  depends on it, and its history.

**Linking reads as a sentence** — *Noise below 70 dB* **is verified by** *Measure cabin noise*. You
start from either end, only what makes sense is offered, and if the other element does not exist
yet you create it right there. Where only one is allowed (one responsible person, one milestone),
it says which one it replaces.

**Map** — the second view of any list, and of the whole project. Every element is a card in its
Why/What/How/Who/When column. There are no lines until you ask: hover a card to see its links,
click it to **focus** on it and its neighbours (one step or two), each saying how it is linked.
**Back** retraces your steps.

**Undo and redo** — the last 100 changes, from the buttons at the top or with `Ctrl+Z` and
`Ctrl+Shift+Z`. Deleting happens at once and offers **Undo** in the message. The history is kept
in memory and shared by everyone on the same server; it starts afresh when a project is opened,
reloaded or imported into, or when its types change.

**Trace** — *Connections* shows how two elements lead to each other, shortest way first and each
step in words. *Coverage* is a grid of any two related types, starting with requirements against
activities: what is covered, what is not, and a click on an empty square to link the two. It
counts direct links only.

**Reports** — the **KPIs**, measured from the links so they cannot drift from the plan (details
below); **Milestones**, what each gate is waiting on; **Workload**, who owns what and for which
gate; and **Tools**, the tool chain with its owners, its qualification, and every hop where data
is re-keyed by hand. A single element also exports as a web page for a review pack, as Markdown or
as JSON, from **Report…** in its details.

**Setup** — *Projects*; *Types & relations*, what this project can hold and the shared library it
came from (see below); *Settings*, every setting the tool reads at startup, editable in the browser
and written back to `setm.toml`; and *System*, for storage health, validation and live performance.

| Key | Does |
|---|---|
| `/` | search |
| `N` | add to the list you are in |
| `E`, `L` | edit or link the element that is open |
| `F2`, `Enter`, `Delete`, `↑` `↓` | rename, open, delete and move, in a list |
| `Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+S` | undo, redo, save |
| `Esc` | close the dialog, or the details |

## Projects: start blank, create, open, load

The app starts with nothing open. The **start page** has three parts:

- **Create a new project** — one short form (below).
- **Or start from something** — a worked example, or a SETM JSON file, each as a *new* project.
- **Your projects** — the ones in `./data/projects/` (the `projects_dir` setting), the configured
  project file, and the ones opened recently, most recent first.

A new project needs a **name** and a starting point:

| Start with | What it holds |
|---|---|
| **Light** (the default) | The essentials: Objective, Requirement, Risk, Activity, Deliverable, Person, Work package and Milestone, with the 15 relations between them. Right for a small team or a first project. |
| **Full** | Everything in the shared library: processes, methods, tools and data exchange, system architecture, parameters and assumptions too. |
| **Choose types…** | Tick exactly what the project needs. Ticking a type brings along the relations it makes possible; a relation with an end that is switched off is greyed out, with the reason shown. |

Under **Choose types…** you can also **add your own**: element types and relations only this
project needs, e.g. a *Test rig* type with a *rig class* field and a *tested on* relation from SE
activity. A new type has a name and description already; you add the question it answers, a colour
and more fields (text, number, date, yes/no, link or a choice from a list, each optionally
required). All of this can be changed later. Programme, phase, chief engineer, description and how
the project is stored (a file, or a database for a large one) are optional, under **More details**.

Home then lists the **next steps**: add objectives, requirements and activities, say who is
responsible, and give each activity a milestone. Each step shows how far along it is and has a
button that takes you there. Steps the project has no types for are left out.

Everything follows from the project's own types: the menu, the forms, what can be linked,
validation and the KPIs. A KPI that has nothing to measure says so instead of failing.

## Types & relations: this project's, and the shared library

Under **Types & relations** in the menu. The files, the API and the command line call these the
*project ontology* and the *master ontology*.

- The **shared library** is the organisation's common vocabulary. SETM keeps it in
  `./data/ontologies/master.json` (the `master_ontology` setting). Until something is first copied
  into it, it is the ontology file SETM ships with, which is never written to.
- **This project's types** are the project's own copy — what it chose from the library plus what
  it added. The copy is saved inside the project, so it moves with the data to any storage
  backend, through export and import, and into Git history. A project made before this existed
  gets a snapshot of the library (restricted to its Light/Full choice) when it is opened.

The two change independently and are brought in step only when you choose. The page has three tabs:

- **This project's types** — each type and relation badged *same as library*, *only here* or
  *changed*. Add, edit or remove one, or **Add from library…**. Removing or changing something the
  project's elements still use is refused, with the reason, so nothing is stranded.
- **Shared library** — what it holds, its version and file, reload after an edit outside SETM,
  download.
- **Differences** — every difference, down to individual fields. Tick some and **Copy to
  library →** or **← Copy to project**. A preview says what comes along — a relation brings the
  types at its ends, a type its parent — and what is kept. Copying to the library saves the file
  with a new version number; other projects take the change only when they copy it themselves.

After an update of SETM, a project keeps the wording it was created with, so relations that were
reworded in the shipped library show up here as *changed* until you copy them.

The Light and Full presets are defined in the ontology file, under `profiles:`, so a methods team
can change what "Light" means. The command line has the same choice: `setm init … --profile light`.

## Command line

Everything the interface does is scriptable, which is the point of
`setm validate` and `setm kpi --fail-under` as CI gates.

```bash
setm serve                              # web interface, on the start page
setm serve json:./data/project.json     # ...or straight into one project
setm init  sqlite:./data/project.db --name "HALO-2" --chief-engineer "A. Okonkwo"
setm init  json:./data/rig.json --name "Test rig" --profile light   # Light configuration
setm info                               # storage, ontology and graph status
setm validate                           # conformance check; non-zero exit on failure
setm kpi --fail-under 70                # CI quality gate
setm kpi --section workload --json
setm kpi --section tool_usage           # the tool chain, licences, qualification
setm report act.mtf --format html --out review.html   # one-element report
setm export --format ttl --out project.ttl
setm export --format csv --out ./csv    # one file per element type
setm import ./from-another-tool.json --merge
setm convert json:./p.json rdf:./p.ttl  # any backend to any backend
setm ontology show | check | export | sync
setm config show | set autosave=false actor=a.okonkwo | path
```

---

## Storage backends

The graph is the same document everywhere; the backend only decides where it
lives. Pick one with a URI:

| URI | Notes |
|---|---|
| `json:./data/project.json` | **the default.** Local file, atomic writes with rolling backups; nothing to configure |
| `gitlab:group/project?path=se/graph.json&branch=main` | the one to move to for a real programme. Every save is a commit: review, blame, rollback, and a compare-and-swap that refuses to clobber a colleague |
| `sqlite:./data/project.db` | single file, plus an append-only change log |
| `rdf:./data/project.ttl` | Turtle/OWL; add `?sparql=<endpoint>` to push to a triple store |
| `gsheet:<spreadsheet-id>` | one worksheet per element type — engineers edit it in the browser |
| `gdrive:<file-id>` or `gdrive:folder/<id>/graph.json` | Drive keeps its own version history |
| `https://host/api/graph` | any service that can `GET` and `PUT` the JSON document |
| `memory:` | throwaway, for tests |

A bare path works too — `setm serve ./project.ttl` infers the backend from the
extension.

Switching is one flag: `--storage sqlite:./data/project.db` once a JSON file
feels small, `--storage gsheet:<id>` when a work package leader wants to
bulk-edit in a browser, `--storage gitlab:my-group/my-project` when the graph
needs an audit trail. A bare `gitlab:` resolves its project from
`SETM_GITLAB_PROJECT` or the surrounding checkout's `origin` remote.
`setm convert` moves an existing graph between any two of them, losslessly.

Credentials are never stored in the graph:

```bash
export SETM_GITLAB_TOKEN=glpat-...            # or --storage-option token=...
export GOOGLE_APPLICATION_CREDENTIALS=./sa.json
```

Adding a backend is one file implementing `load()` and `save()` — see
`setm/storage/base.py`.

## The ontology is a separate file

`ontologies/aerospace-se-core.yaml` — not the application code — defines what a
project may contain: the element types, their properties, the legal relations
and their cardinality. A methods-and-tools team owns it. It is the starting
point of the shared library; the forms, the validation, the RDF export and the
KPIs all follow whatever a project's own copy says. After editing the library
outside SETM, **Reload from file** under *Types & relations* picks it up, and
each project takes the change from **Differences** when it chooses to.

```yaml
node_types:
  Activity:
    extends: Thing
    category: What
    color: "#2563eb"
    properties:
      rationale:
        type: text
        label: Rationale (why this work exists)
        group: Rationale
      effort_days: { type: number, minimum: 0 }

edge_types:
  DELIVERS_AT:
    label: delivers at
    inverse_label: receives   # how it reads from the milestone's side
    question: when          # groups it in the details panel, drives completeness
    domain: [Activity, Deliverable]
    range:  [Milestone]
    cardinality: many_to_one
```

Three things make this work without code changes:

- **`question`** on each relation is what groups an element's links and tells
  the completeness check which questions it leaves open.
- **`roles`** maps semantic names (`activity`, `milestone`, `responsible`) onto
  your type names, so the generic KPI engine finds your concepts even if you
  rename everything. A role that is absent just makes its KPI report
  `available: false` rather than failing.
- **`trace_paths`** are named chains the UI offers as one-click questions;
  `~` walks a step backwards:
  `milestone_to_owners: [~DELIVERS_AT, ~RESPONSIBLE_FOR]`.

Tailor per programme without forking the core file — see
`ontologies/example-programme-overlay.yaml`:

```bash
setm serve json:./data/p.json --ontology ./ontologies/example-programme-overlay.yaml
```

The ontology also exports as OWL, so the vocabulary can be handed to an ontology editor, a
SHACL validator or a triple store:

```bash
setm ontology export --out aerospace-se-core.ttl
```

## Settings

Everything the tool reads at startup is editable on the **Settings** page and, if
you ask it to, written back to `setm.toml` so it survives a restart. The form is
generated from field metadata in `setm/config.py`, the same way element forms are
generated from the ontology: add a setting there and a row appears.

A value can come from four places — the built-in default, the config file, a
`SETM_*` environment variable, or a command-line flag — and the page tags each
field with **which layer won**. That matters more than it sounds: editing a field
that an environment variable is shadowing would otherwise look like it worked and
silently revert on the next start, so the page says so instead.

Three kinds of change behave differently, and the page is explicit about which
is which:

- **Immediate** — autosave, strict validation, default author, KPI targets.
- **Reopens the project** — storage target, backend options, ontology, overlays.
  These rebuild the workspace, so SETM asks first, and refuses to discard unsaved
  work unless you tell it to.
- **Needs a restart** — bind address and port, which are read when the server
  starts.

**Credentials are handled carefully.** A token is never sent to the browser: the
page receives a placeholder, and sending it back unchanged leaves the stored
value alone, so a form that never saw the secret cannot erase it. Saving to the
config file leaves credentials out unless you explicitly tick the box — a token
written to a file outlives the session that needed it, and the environment is the
better home for one.

**Test connection** probes a candidate backend without switching to it, and says
whether a project is already stored there, so you can confirm a GitLab project,
branch and token are right before pointing the live workspace at them.

The same settings are reachable from the CLI:

```bash
setm config show                                 # values, with where each came from
setm config set autosave=false actor=a.okonkwo   # writes setm.toml
setm config path
```

## Weight

Every element and every relation carries `weight`: `low`, `medium` or `high`,
**defaulting to high**. The default is deliberate — nothing should quietly
become unimportant; an engineer has to decide something is low weight.

Weight is not decoration. It:

- **filters** the map — hide low and medium to see only what the programme
  said matters;
- **orders every gap list**, so a red KPI leads with the heaviest offenders;
- drives its own KPI, **high-weight activities fully traced**, which is the one
  most worth putting on a gate slide: it is a gap the programme itself called
  important.

It reaches all 30 relation types through `default_properties` in the ontology,
since relations have no inheritance of their own:

```yaml
default_properties:
  node_types: [weighting]
  edge_types: [weighting]
```

A type that wants different levels simply declares `weight` itself and wins.

## Tools

Tools are elements, not a free-text field. A `Tool` records its vendor,
version, licence model and seat count, and — the part an authority asks about —
its **qualification status**. It links into the graph like anything else:

```
Activity     —uses tool→            Tool
Method       —is implemented by→    Tool
Person       —administers→          Tool
Tool         —exchanges data with→  Tool   (format, and whether it is automated)
```

That last relation is the tool chain, and drawing it explicitly is the point:
every hop is a place data is transformed, and every *manual* hop is a place the
model and the analysis drift apart. SETM counts them
(`manual_tool_handovers`) and the Tools page lists them first.

## KPIs

Two separate things, both live.

**Project KPIs** (`/api/kpi`, under Reports) are queries over the graph, so
they measure the plan rather than a status report about the plan. Each carries a
target, a good/watch/poor band, and the specific elements responsible — click a
red number to get the list:

`objective_coverage`, `activity_ownership`, `milestone_anchoring`,
`process_linkage`, `process_utilisation`, `verification_coverage`,
`tool_linkage`, `tool_qualification`, `manual_tool_handovers`,
`high_weight_traceability`, `traceability_completeness`, `orphan_rate`,
`dependency_cycles` — plus per-gate readiness, per-person workload,
per-work-package health, the tool chain and the weight distribution. The overall
health score is the mean attainment of every measurable KPI against its target;
an empty project has no score rather than a bad one.
Targets are programme-specific, so every one of them is editable on the Settings
page and applies to the interface, the API and the `--fail-under` CI gate alike.

**Application performance** (`/api/kpi/app`, the System page) is measured inside
the server: request and storage latency with p50/p95/p99, error rates, graph
size, memory and thread count. The same numbers are exposed for scraping:

```bash
curl localhost:8765/metrics     # Prometheus text format
```

## HTTP API

`GET /api/routes` lists everything. Until a project is open, the project routes answer
`409 No project is open`. The essentials:

```
GET    /api/graph?type=Activity&q=thermal
POST   /api/nodes                      PATCH/DELETE /api/nodes/{id}     # POST takes an optional link
POST   /api/edges                      PATCH/DELETE /api/edges/{id}     # PATCH: type, source, target, properties
POST   /api/undo                       POST /api/redo                   # {change?} — 409 if something newer happened
GET    /api/edges/allowed?source_type=Activity     # what the ontology permits
GET    /api/nodes/{id}/trace           # who/when/why/how/what + gaps
GET    /api/nodes/{id}/context?depth=2
GET    /api/nodes/{id}/impact?direction=out
GET    /api/nodes/{id}/report?format=html|md|json[&download=1]
GET    /api/paths?source=…&target=…&directed=false   # how two elements connect
GET    /api/gaps                       # missing links the KPIs count
GET    /api/coverage?rows=Requirement&columns=Activity
GET    /api/kpi  |  /api/kpi/app  |  /api/validate  |  /metrics
GET    /api/settings                   PATCH /api/settings
POST   /api/settings/test-storage      POST  /api/settings/reopen
GET    /api/projects                   POST  /api/projects   POST /api/projects/open
GET    /api/ontologies                 GET   /api/ontologies/master
GET    /api/ontologies/compare         POST  /api/ontologies/merge {direction, items, dry_run}
POST   /api/project/ontology/element-types|relations     PUT/DELETE …/{name}
GET    /api/export?format=json|ttl|owl|csv         POST /api/import
```

Errors are typed JSON (`validation_error`, `conflict`, `not_found`, …) with the
offending property named. Set `api_token` to require `X-SETM-Token` (the header
only — a token in the URL is refused, since URLs end up in logs and history);
pass `X-SETM-User` to record who made a change.

## Security

SETM is a local web application, so the attacks that matter arrive through your
own browser. They are refused by default:

- **Cross-site requests.** A page on another site cannot change your graph:
  anything that writes must come from SETM's own pages, or from a non-browser
  client such as `curl` or a script.
- **DNS rebinding.** Requests addressed to a host name the server does not
  answer to are refused (`421`), so a hostile domain re-pointed at `127.0.0.1`
  gets nothing.
- **Server-side request forgery.** The settings page cannot point storage at an
  internal address, or send the server's own GitLab/HTTP credentials to a host
  they were not configured for. Storage set on the command line or in
  `setm.toml` is yours to choose and is not restricted.
- **Headers.** A strict Content-Security-Policy, `nosniff`, `no-referrer` and
  no framing, on every response. Oversized or malformed requests are refused
  cleanly, and internal errors never echo their details.

Three settings widen this when a deployment needs it — `allowed_hosts` (names a
wider-bound server is reached under), `allowed_origins` (another site that may
write) and `remote_storage_hosts` (an internal GitLab or PLM service the
settings page may use). If you bind beyond `127.0.0.1`, set an `api_token` too.
The full threat model is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#10-security-model).

---

## Architecture

The full architecture document — layers, request lifecycle, the ontology and
data model, storage, the graph store, KPI engine, browser client, security
model, performance and extension points, with diagrams — is
**[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**. In brief:

Layered, each depending only on the one below, which is why a backend or a KPI
is a small isolated change:

```
setm/web/          vanilla JS: menu, lists, map, details, linking, trace, reports — no build step
setm/api/          route table (routes.py) + stdlib server (server.py) + ASGI (asgi.py)
                   + one security layer both servers share (security.py)
setm/config.py     settings, their provenance, and the settings-page metadata
setm/workspace.py  ties ontology + storage + graph together; autosave
setm/report.py     single-element reports as HTML, Markdown or JSON
setm/kpi/          project KPIs (metrics.py) and app telemetry (telemetry.py)
setm/graph/        indexed store (store.py), undo/redo (history.py), traversal (query.py), accel hook
setm/storage/      pluggable backends behind one ABC + a URI registry
setm/serialize/    Turtle/OWL reader+writer, spreadsheet tables
setm/ontology/     schema, loader (inheritance, overlays), validator, master/project, compare
setm/model.py      Node, Edge, GraphDocument — plain dataclasses
```

Deliberate choices worth knowing about:

- **Zero required dependencies.** The server is `http.server`, the Turtle
  reader/writer is hand-written, the front end has no build step and no CDN. It
  installs on a locked-down engineering workstation and runs offline. Optional
  extras (FastAPI, rdflib, google-auth, PyYAML) are imported lazily and fail
  with an instruction rather than a traceback.
- **Route handlers are pure functions** of `(workspace, request)`, so the stdlib
  server and the FastAPI adapter serve the identical route table.
- **Validation happens on write**, in the store, not in the UI — the CLI, the
  API and an import all get the same guarantees.
- **Every element carries provenance** (created/updated by whom, revision,
  source) and writes take an optional `expected_revision` for optimistic
  locking.

## Performance and scale

The graph is held in memory and indexed; reads are dict lookups, and a write is
O(degree) plus validation. Measured on a synthetic programme of **6,468 elements
and 26,857 relations** (single CPython process, no Rust extension):

| Operation | Time |
|---|---|
| Trace one activity (who/when/why/how/what + gaps) | 0.05 ms |
| Neighbourhood, depth 2 | 2.4 ms |
| Cycle detection over the dependency network | 16 ms |
| Full graph read (what the UI loads) | 25 ms |
| Whole-graph conformance validation | 0.26 s |
| Full KPI report (13 KPIs + 7 breakdowns) | 0.29 s |
| Bulk import, every edge validated | 20 µs/edge |

The KPI report is about twice as fast as it was. Type reasoning ("may this type
take part in that relation") is now cached per ontology rather than re-derived for
every element — one report used to make 342,000 `is_a` calls. After an edit the
browser patches its own copy of the graph from the server's reply instead of
downloading the whole graph again. The before/after measurements, and how
correctness was checked, are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#11-performance).

Long lists show 200 rows at a time and the coverage grid its first 200 rows and
100 columns, always saying what is left out, so a large project stays quick in
the browser. Two costs are pinned by tests rather than left to drift. Cardinality is
enforced against the two endpoints' own indices rather than by rescanning the
edge type — the difference between 0.7 s and 15 s on that import. And
traceability completeness, which four KPIs need, is computed once per activity
and shared, which is why adding the tool and weight KPIs made the report
*faster* rather than twice as slow.

For a much larger programme:

- `rust/setm_core` is an optional PyO3 extension for breadth-first traversal.
  `setm/graph/_fastpath.py` uses it if importable and falls back to Python
  otherwise; the System page reports which is live. Build it only if traversal
  shows up in the latency figures — see that crate's README.
- `setm.api.asgi` runs under uvicorn/gunicorn for TLS and process management.
  **One writer process**: the graph is per-process in-memory state, so multiple
  writable workers would diverge. Threads handle concurrency fine. Read-only
  replicas can be scaled freely.

## Testing

```bash
pip install -e '.[dev]'
pytest                      # 421 tests
```

Covering ontology inheritance and validation, graph mutation and traversal,
undo and redo of every kind of change,
lossless round-trips through every file backend and exchange format, the full
API surface, KPI computation, the CLI, the HTTP server end to end, the security
layer against a live server (`test_security.py`), and each performance
optimisation against the plain computation it replaced, including a threaded
read/write stress test (`test_performance.py`).

## Repository layout

```
setm/                  application
ontologies/            aerospace-se-core.yaml + example programme overlay
docs/                  ARCHITECTURE.md — the architecture document
rust/setm_core/        optional traversal accelerator
tests/                 test suite
setm.toml.example      configuration template
```

## Configuration

Lowest priority first: defaults → `setm.toml` → `SETM_*` environment variables →
command-line flags. Edit it on the Settings page, with `setm config set`, or by
copying `setm.toml.example` to `setm.toml` and editing it by hand.

## Status

Working MVP. A local JSON file out of the box; GitLab when the graph needs
the organisation's configuration management behind it.

Sensible next steps: multi-user write concurrency beyond the compare-and-swap
GitLab gives (the in-memory graph is still single-writer), a diff view between
two commits of the graph, and importers for requirements management tools and SysML v2 — the
`Tool` type now gives those importers somewhere to record which tool the data
came from.

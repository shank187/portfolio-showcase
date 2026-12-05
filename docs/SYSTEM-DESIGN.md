# System design

How the backend is put together, what it stores, and what each choice costs. It describes a site with one owner, running as one API instance on a small server.

## Components

| Part | Role |
|---|---|
| Cloudflare | Sits in front of the server |
| Nginx | TLS, static files, proxy to the API, session check before serving admin pages |
| Static Astro build | The public pages (not in this repo) |
| Node API | Plain `node:http` server running the request handlers and the MCP endpoint |
| SQLite | Content, settings, messages, events, history, audit log |
| Data volume files | Password hash, token hashes, uploaded media |

## Database

### One table

The VPS store is a single SQLite table ([storage.js](../api/vps/storage.js)):

```sql
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS entities (
  collection    TEXT NOT NULL,
  partition_key TEXT NOT NULL,
  row_key       TEXT NOT NULL,
  entity        TEXT NOT NULL,  -- JSON
  PRIMARY KEY (collection, partition_key, row_key)
) STRICT;
```

It copies the shape of Azure Table Storage (partition key, row key, one entity), so the same handlers run on SQLite, on Azure and on the in-memory store. A store only has to provide `insert`, `upsert`, `remove` and `query` by partition key or partition range. SQLite answers those queries from the primary key index.

### Collections

| Collection | Partition key | Row key | Holds | Kept |
|---|---|---|---|---|
| `content` | `site` | `content` | The whole content document | One row, replaced on save |
| `settings` | `site` | `current` | Availability, status line, announcement, feature switches | One row, replaced on save |
| `content_history` | `content` or `settings` | reverse time | Versions replaced by MCP saves, with tool and token label | Last 30 of each |
| `mcp_audit` | day | reverse time | Tool, token label, summary of the change | Not pruned |
| `messages` | `inbox` | reverse time | Email, reason, message, day, read flag | Until deleted |
| `events` | day | reverse time | Session id, type, path, label, value, device class, referring host | Not pruned |

Row keys for time-ordered rows are `9999999999999 - now`, zero-padded, plus a random suffix. An ascending index scan then returns the newest row first, and two writes in the same millisecond get different keys. Day partitions make "the last 30 days" a range query on the key.

### The content document

All editable content is one JSON document with 21 collections (projects, chapters, photos, timeline and so on), described by [content-schema.json](../api/lib/content-schema.json). On every save the server rebuilds the document from the schema:

- unknown keys are dropped,
- each field is checked for type and length, and links must be site paths, `https:`, `mailto:` or `tel:`,
- items missing a required field are dropped,
- duplicate ids are made unique and references to missing categories are cleared.

The document is split into properties of 30,000 characters, at most 15 of them (450,000 characters), because an Azure Table property holds at most 64 KB. SQLite stores the same entity.

The public read removes hidden items and drafts on the server. An uploaded file is served to visitors only if that public view links to it.

### Outside the database

| Where | What |
|---|---|
| `admin-credential.json` | Salt and scrypt hash of the password |
| `mcp-tokens.json` | Per token: id, label, scopes, SHA-256 hash, creation date (20 at most) |
| `media/` | Uploaded files under random names, written to a `.part` file and then renamed |
| Process memory | Sessions, sign-in attempts, rate limit counters, a 30 second cache of published media names, the daily GitHub calendar |

## Request flows

### Public read

`GET /api/content` reads one row, removes what visitors may not see, and answers with `Cache-Control: public, max-age=60, stale-while-revalidate=300`. If storage fails it answers `200` with `{}`, so the page can keep the data it was built with.

### An agent saving content

```mermaid
sequenceDiagram
  participant C as MCP client
  participant M as MCP tool
  participant H as Content handler
  participant D as Store
  C->>M: upsert_project (dry_run: true)
  M->>H: read the whole document
  H->>D: query content
  M-->>C: diff, warnings, "expect" version
  C->>M: same call with expect, after the owner agrees
  M->>M: check version and hourly write limit
  M->>D: keep a copy of the current version
  M->>H: PUT with ?expect=
  H->>H: wait in the write queue, compare versions, validate
  H->>D: upsert content
  M->>D: audit entry
  M-->>C: saved, previous_version
```

The dry run and the owner's agreement are instructions the server gives the client. The server does not force them. What it does enforce is the token scope, validation, the version check, the hourly limit and the copy of the old version.

### Concurrency

The content document carries an `updated` timestamp that works as its version. A save sent with `?expect=<updated>` gets `409` if the stored version is newer. Inside one process, content saves run one after another through a promise queue, so no other save can land between the check and the write. MCP saves always send the version they read.

### A static release

```mermaid
flowchart LR
  A[Unpack build beside live one] --> B[Copy old hashed assets]
  B --> C[nginx -t]
  C --> D[Swap with two renames]
  D --> E{HTTPS checks pass?}
  E -->|yes| F[Keep previous build on the host]
  E -->|no| G[Swap back]
```

The checks expect `200` on `/`, a redirect on `/admin/` and `401` on an admin API route. A lock file allows one release at a time. There is a very short gap between the two renames. Releasing the API means restarting its container, which pauses it for a few seconds.

## Security boundaries

| Boundary | Control |
|---|---|
| Internet to API | The API publishes no port; Nginx reaches it over a private Docker network |
| Nginx to API | Nginx overwrites `X-Portfolio-Client`; the API deletes any `x-ms-client-principal` a client sends |
| Browser to admin | scrypt (N=32768, r=8, p=3), `__Host-` cookie, 8 hour sessions stored by hash, same-origin check on signed-in writes |
| Agent to MCP | Bearer token per client, scopes, 120 requests a minute per address, 60 saves an hour per token, body read only after the token checks out |
| Agent to content | The same validation as the editor; tool results carry a note to treat stored text as data |
| Public writes | Contact: 5 per address per 10 minutes, 300 a day. Events: 60 batches per address per 10 minutes, 30,000 events a day |
| Uploads | Type allow list, first bytes checked, size limits, random names |
| Container | Non-root, read-only filesystem, no capabilities, no new privileges, 256 MB, 0.75 CPU, 80 processes |

Changing the password ends existing sessions. Revoking a token takes effect on the next request.

## Technical choices and trade-offs

| Choice | What it gives | What it costs | Reconsider when |
|---|---|---|---|
| SQLite through `node:sqlite` | No database server and no driver dependency; the data is one file on a volume | Calls are synchronous and block the event loop; one writer; tied to one machine | There is real write traffic or a second API instance |
| One key-value table with JSON entities | The same handlers on three stores; a new field needs no migration | No joins, foreign keys or column checks; the SQLite adapter parses the filter strings the Azure API expects | The data has to be queried by its fields |
| Content as one document | One read, an atomic save, one version number, history is a copy | Each save rewrites everything; two people editing different items still conflict; 450,000 character cap | Several editors, or the content outgrows the cap |
| Optimistic version check | No locks to leak; the later save is told to read again | The loser redoes the change; the queue only works inside one process | More than one instance (move the check into the database write) |
| Validation drops what is invalid | A stray field never blocks a save; stored data always fits the schema | A refused value can disappear quietly, so the MCP tools report warnings | Callers need a hard error |
| Sessions and limits in memory | The API never stores visitor addresses; ending a session is deleting it | A restart signs the owner out and resets the limits | More than one instance |
| Static bearer tokens for MCP | Small, easy to revoke, scoped per client | No expiry and no OAuth flow | Other people's clients need access |
| Stateless MCP, a new server object per request | No MCP session to keep; each request only registers the tools its scopes allow | Setup work on every request | Tools need to push messages to the client |
| `node:http` with no framework | Two runtime dependencies (the MCP SDK and zod) | Routing, body limits and headers are written by hand | The route list keeps growing |
| Media as files | Keeps the database small | Needs backing up alongside the database | More than one machine (use object storage) |
| Own request signing for Azure | No Azure SDK | Signing code to maintain, and no tests against Azure here | Azure becomes the main target |

## Failure behaviour

| What fails | What happens |
|---|---|
| Storage on a public content or settings read | `200` with `{}` or the default settings |
| Storage on a save, an upload or the inbox | `503` |
| Storage on the contact form | `503` asking the visitor to email instead |
| GitHub calendar refresh | The last good copy is served for up to 25 hours, then the endpoint answers `503` until a fetch works |
| Release checks | The previous build is swapped back |
| API restart | Data stays on the volume; sessions and limits start empty |

## Known limits

- Statistics queries stop at 50,000 rows, read from the oldest day. A busy enough range would drop the newest days. Daily totals, or reading newest first with paging, would fix it.
- `events` and `mcp_audit` have no retention job, so they grow until removed by hand.
- Only MCP saves create history and audit entries. Saves from the admin editor do not.
- An MCP save writes the history copy, the content and the audit entry separately. A crash between them can leave a copy with no save, or a save with no audit entry.
- Settings saves have no version check.
- Each analytics event is its own insert, up to 40 per batch.

## Running more than one instance

These assume a single process and would have to move first:

1. Sessions, rate limits and the MCP write counter, into a shared store.
2. The content version check, into a conditional write in the database.
3. SQLite, to a database server, by writing another adapter with the same four methods.
4. Media, credentials and token hashes, off the local disk.

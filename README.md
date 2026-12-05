# Aymane Elbour's portfolio: the backend, opened up

[![CI](https://github.com/shank187/portfolio-showcase/actions/workflows/ci.yml/badge.svg)](https://github.com/shank187/portfolio-showcase/actions/workflows/ci.yml)

My portfolio has plain pages for a quick read, a 3D room you can walk around, and a back office I can also edit through Claude. This repo holds the backend, the QA tools and the deploy templates, runnable with placeholder content.

**Live at [aymaneelbour.com](https://aymaneelbour.com)**

<a href="https://lnkd.in/p/ekntTxQg"><img src="docs/media/linkedin.svg" width="18" alt=""> Watch the launch video on LinkedIn (4:43)</a>

| Home | 3D room |
|---|---|
| ![Home page](docs/media/home.webp) | ![The 3D room at night above New York](docs/media/room.webp) |
| **The laptop inside the room** | **A case study page** |
| ![A small desktop running on the in-room laptop](docs/media/laptop.webp) | ![Case study page](docs/media/case-study.webp) |

The site's real repository is private because it holds my personal content. This one has a fresh history and only the code I chose to publish. The frontend and the 3D room source are not included.

## Architecture

```mermaid
flowchart LR
  B[Browser] --> CF[Cloudflare]
  C[Claude or another MCP client] --> CF
  CF --> N[Nginx]
  N -->|pages| S[Static Astro build]
  N -->|/api, /.auth, /mcp| A[Node API in a locked-down container]
  A --> D[(SQLite)]
  A --> M[(Uploaded media)]
```

## Database and system design

The VPS store is one SQLite table, `entities(collection, partition_key, row_key, entity)`, with a JSON entity per row. It mirrors Azure Table Storage, so the same handlers run on both.

| Collection | Holds | Kept |
|---|---|---|
| `content` | All editable content as one document, 21 collections | Current version |
| `settings` | Availability, status line, switches | Current version |
| `content_history` | Versions replaced by MCP saves | Last 30 |
| `mcp_audit` | Which token changed what | Not pruned |
| `messages` | Contact form inbox | Until deleted |
| `events` | Anonymous page events | Not pruned |

The main trade-offs:

| Choice | Gain | Cost |
|---|---|---|
| SQLite over a database server | Nothing extra to run, data in one file | One machine, synchronous calls |
| JSON entities over normalized tables | One handler code path, no migrations for new fields | No joins or database constraints |
| Content as one document | Atomic saves and simple version history | Every save rewrites it, and unrelated edits can conflict |
| Sessions and rate limits in memory | No visitor addresses stored | Reset on restart, one instance only |

[docs/SYSTEM-DESIGN.md](docs/SYSTEM-DESIGN.md) has the schema, key design, request flows, security boundaries, every trade-off, failure behaviour and what would have to change to run more than one instance.

## Features

- **MCP server** with 17 tools, so Claude can read and update the site's content. Per-client tokens with `read`, `write` and `messages` scopes, dry runs, version history, restore and an audit log.
- **Content store** driven by one schema file ([content-schema.json](api/lib/content-schema.json)).
- **Admin sign-in** with an scrypt password hash and server-side sessions.
- **Visitor analytics** without cookies or stored IP addresses.
- **Contact inbox** with a honeypot field, a minimum fill time and rate limits.
- **Media uploads** checked against their first bytes (magic numbers).
- **GitHub activity** read once a day from the public contribution calendar.
- **QA tools**: broken links, page order, redirects and repeated text on a built static site.
- **Skyline generator** that turns NYC open data building footprints into the compact file behind the room's window. The live site uses about 2,000 footprints.

## Claude updating the content

A dry run against the local demo returns the diff and saves nothing:

```json
{
  "dry_run": true,
  "changes": [
    {
      "collection": "projects",
      "id": "example-project",
      "change": "changed",
      "fields": { "status": { "before": "In progress", "after": "Shipped" } }
    }
  ],
  "warnings": []
}
```

## Engineering decisions

**One path for every write.** MCP tools call the same handlers as the admin editor, so both get the same validation and the same conflict check. An agent cannot save something the editor would refuse.

**No silent overwrites.** A save can say which version it started from. If someone saved in between, it gets a `409`. On the VPS server, content saves also wait in a queue so two of them never interleave.

**Agents are treated as untrusted.** Tool results carry a note to treat stored text as data. Write tools support dry runs, the inbox scope is off unless asked for, writes are capped per hour, and the replaced version is kept. These lower the risk of prompt injection. They don't remove it.

**Secrets are stored as hashes.** The server keeps a SHA-256 hash of each token and a scrypt hash of the password. The session cookie is `__Host-`, `HttpOnly` and `Secure`, and signed-in writes must come from the same origin.

**Little visitor data.** Analytics keep a random per-tab id, the page, the referring host, the click label, time on page and device class. Rate limits use a salted hash of the address that only lives in memory.

**Locked-down container.** It runs as a non-root user with a read-only filesystem, no Linux capabilities, no published ports, and memory, CPU and process limits ([run-api.sh](deploy/run-api.sh)).

**Releases roll back on failure.** A static build is staged beside the live one inside another app's running Nginx container, swapped in, checked over HTTPS and swapped back if a check fails ([publish-build.sh](deploy/publish-build.sh)). Nginx is not restarted. Deploying the API itself pauses it for a few seconds.

**Two storage backends.** SQLite on a VPS, Azure Table and Blob storage over their REST APIs, and an in-memory store for tests. The backend's only npm dependencies are the MCP server SDK and zod.

## Known limits

- Rate limits and sessions live in memory, so they reset on restart and assume one instance.
- Settings saves have no conflict check, and on Azure the content check is not backed by a write queue.
- Only MCP saves create version history. Analytics events and the audit log have no retention job.
- Statistics queries stop at 50,000 rows from the oldest day, so a busy range would drop the newest days.
- The Azure storage adapters have no tests here.
- Sign-in caps how many attempts run at once. A flood from many addresses could delay the owner's sign-in.
- The rate limits trust a client address header that the proxy must overwrite. Behind a CDN, Nginx needs the real visitor address configured first.

## Tech stack

Node.js, SQLite, Model Context Protocol, zod, Nginx, Docker, GitHub Actions. The live frontend uses Astro, React, TypeScript and Three.js (react-three-fiber).

## Quickstart

Needs Node 22.13 or newer.

```bash
git clone https://github.com/shank187/portfolio-showcase
cd portfolio-showcase
npm run setup
npm test
npm start
```

`npm start` runs the API and MCP server on `localhost:8080` with placeholder content, and prints a demo token and the command that connects Claude Code. The admin editor UI is not part of this repo.

## Tests and CI

`npm test` runs the backend smoke test (tokens and scopes, dry runs, conflicts, restore, uploads, validation), the SQLite store, the QA tools on a generated site, and the skyline generator on sample footprints. CI also runs lint, a format check and a syntax check of the deploy scripts.

## Layout

| Path | What |
|---|---|
| `api/` | Request handlers, shared libraries, the VPS server and the MCP server |
| `demo/` | Local start script and placeholder content |
| `tools/qa/` | Checks for a built static site |
| `tools/skyline/` | NYC open data to skyline geometry |
| `deploy/` | Templates for Nginx, the container and static releases |
| `docs/` | System design notes and screenshots |

I built the site with a lot of AI help. Choosing the direction, connecting the pieces and checking that they work was my job.

I'm a software engineering student at 1337 (42 Network) in Morocco, open to internships and junior roles.
[LinkedIn](https://www.linkedin.com/in/aymane-elbour-19315a253) · [GitHub](https://github.com/shank187) · [Portfolio](https://aymaneelbour.com)

Code under the [MIT licence](LICENSE).

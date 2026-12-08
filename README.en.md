# Web3D Platform - 3D Model Generation & Management Platform (Offline Deployment & DB Convention Guide)

> English | [中文](README.md)
>
> Version: v0.3+ ｜ Last updated: 2026-11-15
> This document contains the project introduction (public part) plus the relationship between
> the **dev database / production database**, the meaning of "sync" (not "migrate & replace"),
> data-integrity guarantees, the one-click deployment loop, and the **database conventions**
> that prevent "wrong DB / missing table / lost data" issues.

---

## 📋 Introduction

Web3D is a full-stack 3D model generation and management platform that integrates multiple AI 3D generation engines, providing an all-in-one solution from model generation, display, management to a website template engine. It supports **image-to-3D model generation**, **3D model gallery display**, **unified admin control**, and more.

---

## 📸 Admin UI Preview (one real screenshot per visible menu)

> **35 pages / 11 groups**, 1440×900 captures from the local environment (admin login), each with a Chinese + English function description.
> **Full index: [Admin Menu Preview](docs/04-开发文档/Admin-Menu-Preview-v1.0.md)** ｜ [中文预览](docs/04-开发文档/后台菜单界面预览-v1.0.md)
> Last refreshed: 2026-12-08 (added 4D Assets / Orbit Capture / Skeleton Motion / Dev Knowledge; all 35 pages recaptured).

| Group | Menus (screenshots in the full index) |
|:--|:--|
| Overview / Models | Dashboard, 3D Models, 4D Assets, Model Attributes, Scene Composer, Annotation Editor, 3D Space Editor |
| Engine / Generation | Asset Center, Dashboard Templates, 3D Generation, Official 3D Models, Threepipe Editor, SuperSplat Editor, img2threejs |
| Gaussian / Model Tools | Local Gaussian, VideoToImgs, Orbit Capture, Skeleton Motion, Supersplat Fetch, Model Convert, Streaming Test |
| Mobile / AI | Mobile Management, AI Assistant, Model Config, Exec Logs, Conversation Memory, AI Tools |
| Tasks / Ops / System | Task Center, Development Knowledge, Ops Center, Schema Dict, Platform Health, Outputs Cleanup, Nav Menus, API Keys |

<img src="docs/04-开发文档/assets/menu-preview/01-dashboard.png" alt="Dashboard" width="49%" /> <img src="docs/04-开发文档/assets/menu-preview/02-models.png" alt="3D Models" width="49%" />
<img src="docs/04-开发文档/assets/menu-preview/03-web4d-assets.png" alt="4D Assets" width="49%" /> <img src="docs/04-开发文档/assets/menu-preview/30-ops.png" alt="Ops Center" width="49%" />

> Refresh after UI changes: `node scripts/capture-menu-preview.mjs && node scripts/build-menu-preview-md.mjs`
> (Flags page-level faults only — Vite overlay / 404 / blank / error toast / pageerror; business status text in tables is not a fault. Hidden menus are excluded.)


---

## 1. Core Concept: Dev DB ≠ Prod DB — it is "sync", not "migrate & replace"

| Environment | Database | Location | Purpose |
|-------------|----------|----------|---------|
| **Dev** | SQLite | `backend/web3d.db` | Local fast development, schema changes. **This is the most complete dev DB** (35 tables). |
| **Prod** | PostgreSQL | container `web3d-postgres` (db `web3d`) | What the customer actually runs: persistent, high-performance. |

**Key rules (avoid semantic confusion):**

1. **We do NOT "migrate SQLite away and stop using it".** SQLite is the *dev-state* source; PostgreSQL is the *runtime-state* database. Both coexist long-term.
2. We **sync** the dev DB's **initial seed data** (accounts, models, templates, configs…) into PostgreSQL so the delivered system is "ready to use".
3. Business data produced after go-live (user uploads, training tasks, audit logs…) lives **only in PostgreSQL** and is never written back to SQLite.
4. When the customer upgrades the backend image, production data is preserved (volume persists) and is never overwritten.

> ⚠️ **Historical pitfall**: a dummy `backend/database/web3d.db` (68KB, empty) was once mistaken for the dev DB. It has been deleted. The **only** correct dev DB is **`backend/web3d.db`**.

---

## 2. Database Conventions (hard requirements, prevent omissions)

### 2.1 ORM tables — must be explicitly imported in `models/__init__.py`

**Root-cause lesson:** `app/models/template.py` (`scene_templates`/`template_versions`) and
`app/models/llm_model.py` (`llm_model_configs`) were never imported into `Base.metadata`,
so those tables were not registered → PostgreSQL never created them → data was missing.

**Rules:**
- After adding a model file, **you must** add `from app.models.xxx import ...` in `app/models/__init__.py`.
- That file's header already documents this requirement.
- On startup, `schema_sync` runs `create_all()`, which builds every registered ORM table.

### 2.2 Non-ORM tables — must ship a `CREATE TABLE` script under `database/migrations/`

Some tables (e.g. `opensplat_tasks`, `schema_dict`, `nav_menu_settings`, `nav_menu_versions`)
are created by **standalone raw-DDL scripts**, not via ORM.

**Rules:**
- Such tables must have `CREATE TABLE IF NOT EXISTS ...` inside `database/migrations/*.py`.
- `schema_sync` **auto-discovers** `CREATE TABLE` statements in `database/migrations/*.py` and
  runs `CREATE TABLE IF NOT EXISTS` — **no hand-maintained list needed**. Adding a table only
  requires writing the script; it is picked up automatically.
- Never hard-code a non-ORM table list in code (that is exactly why `llm_model_configs` etc. were missed before).

### 2.3 Enum changes — constraints auto-align, no manual PG edit needed

If an ORM `SQLEnum` column gains a value (e.g. `models_3d.format` adds `streaming`/`sog`),
the old PostgreSQL `CHECK` constraint becomes stale → inserting the new value raises
`CheckViolation` → **the whole table sync fails silently**.

**Guarantee:** `schema_sync` step 4 **derives and rebuilds CHECK constraints from the ORM
`SQLEnum` values automatically**, filling in missing values — eliminating this class of bug.

### 2.4 Three lines of defense against omissions

| Line | Mechanism | Covers |
|------|-----------|--------|
| Compile-time | full import in `models/__init__.py` | ORM table registration |
| Startup | `schema_sync` (create_all + add columns + auto-discover non-ORM + constraint align) | table/column/constraint structure |
| Startup | `AutoSeed` (background sync of `seed/web3d.db`) | initial data rows |

---

## 3. Data Integrity Verification (required before delivery)

Compare SQLite source (`backend/web3d.db`) with PostgreSQL target:

```bash
# Table counts
sqlite3 backend/web3d.db "SELECT count(*) FROM sqlite_master WHERE type='table';"
docker exec web3d-postgres psql -U web3d_user -d web3d -c \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';"

# Row counts (per table)
# SQLite
python -c "import sqlite3; c=sqlite3.connect('backend/web3d.db'); ..."
# PostgreSQL
docker exec web3d-postgres psql -U web3d_user -d web3d -c \
  "SELECT table_name, (xpath(...)) FROM ...;"
```

**Acceptance criteria:**
- PG tables = SQLite tables − 1 (minus `alembic_version`, dev-only, not needed in prod)
- PG total rows ≈ SQLite total rows (difference = a few `users` duplicate-key skips, normal)
- Key tables must have data: `models_3d`(132), `opensplat_tasks`(51), `schema_dict`(34), `llm_model_configs`(≥2)

---

## 4. One-Click Deployment Loop (customer)

### 4.1 Package layout (`release-offline/`)

```
release-offline/
├── deploy.bat                    # customer one-click deploy (Windows)
├── backend/
│   ├── docker-compose.offline.yml
│   ├── images/                  # offline image tars (already exported, all fixes included)
│   │   ├── web3d-backend.offline.tar
│   │   ├── web3d-nginx.offline.tar
│   │   ├── postgres-16-alpine.tar
│   │   ├── redis-7-alpine.tar
│   │   ├── minio-latest.tar
│   │   ├── node-current-alpine.tar   # for web3d-convert build
│   │   └── web3d-convert.offline.tar
│   └── seed/web3d.db            # dev seed data (source synced into PG)
└── src/web-frontend/dist/       # frontend static build (mounted by nginx)
```

### 4.2 Customer steps

```bat
cd release-offline\backend
deploy.bat --reload      # load images + start all containers + self-check
```

- `--reload`: if the loaded image fingerprint changed, skip `docker load` and just restart.
- Self-check: auto `curl http://localhost:8000/health` and `http://localhost/`.
- Wait ≤ 90s; "all ready" means deployment succeeded.

### 4.3 Access URLs

- Frontend home: `http://<server-ip>/`
- Login page: `http://<server-ip>/login.html`
- Backend API: `http://<server-ip>/api/v1/...` (nginx proxies correctly, no `/api` prefix stripped)

### 4.4 Manual fallback deploy (when deploy.bat misbehaves)

If `deploy.bat` only prints a few `[DEBUG]` lines and then stops at `Press any key to continue` (no `[ERROR]`, no `loading offline images`), the bat file on this machine likely has hidden characters / BOM, so the batch parser skipped the middle logic. **Do not keep retrying the bat** — use the equivalent manual commands:

```bat
cd /d release-offline\backend
for %f in (images\*.tar) do docker load -i "%f"
docker compose -f docker-compose.offline.yml up -d
```

- Line 1 loads all image tars under `images/`, equivalent to deploy.bat's image-load step.
- Line 2 `docker compose up -d` starts all containers, equivalent to deploy.bat's start step.

**Fixing `<none>:<none>` images**: after `docker load`, an image may show as `<none>:<none>` in Docker Desktop (e.g. `web3d-backend` becomes dangling). `docker compose` will fail because it cannot find the `image: web3d-backend:offline` tag. Re-tag it manually:

```bat
docker tag 8801dc348400 web3d-backend:offline   # replace <image-id> with the actual Image ID
```

After everything is verified, free space by pruning dangling/old images: `docker image prune -f`.

> Prerequisite: confirm `release-offline\backend\images\*.tar` is fully extracted (should be 10 tars). The manual commands bypass all bat logic and are the final fallback.

---

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| All `/api/*` return 404 | nginx `proxy_pass` trailing `/` strips the prefix | ensure `location /api/ { proxy_pass http://backend_api; }` (no trailing slash) |
| Login/query 500 `column X does not exist` | schema drift, old table missing column | `schema_sync` auto-adds columns; if still missing check ORM import |
| Whole table 0 rows but SQLite has data | stale CHECK constraint / non-ORM table not created | startup log shows `[SchemaSync]`; ensure `database/migrations` has the DDL |
| `relation does not exist` for a table | non-ORM table missing its DDL script | add `CREATE TABLE IF NOT EXISTS` under `database/migrations/` |
| Data lost after image upgrade | postgres volume deleted by mistake | never delete the `web3d-postgres` volume; `docker compose down` keeps volumes |
| `deploy.bat` stuck at `Press any key`, no `[ERROR]` / no `loading` | bat file hidden chars / BOM break parsing | use the §4.4 manual commands; or `findstr /n pause deploy.bat` to confirm only 1 pause |

---

## 6. Developer Checklist (after every schema change)

- [ ] New model imported in `models/__init__.py`
- [ ] Non-ORM table has `CREATE TABLE IF NOT EXISTS` in `database/migrations/*.py`
- [ ] Local `docker compose up` shows no `[SchemaSync] skip` errors
- [ ] Enum value change needs no manual PG edit (constraint auto-aligns)
- [ ] Run "Section 3 Data Integrity Verification" before delivery
- [ ] Re-`docker save` images and replace the tars under `release-offline/backend/images/`

---

## 7. Backend-only Packaging & Local Replace (when only backend code changed)

> If you only changed backend code (e.g. fixed a customer crash / added an endpoint), **do NOT rebuild
> frontend / nginx / convert / the 7 base images**. Use the incremental flow below to update only the
> backend image and avoid redundant packaging.

### 7.1 `build-backend-only.bat` (backend only, isolated)

This script runs standalone and **does NOT call** `build-offline.bat`. It does only 4 things:

1. Ensure the base image is loaded (training build `web3d-opensplat:cpu`, else `python:3.12-slim`) — skipped if already present locally (idempotent).
2. Build `web3d-backend:offline` (same Dockerfile as the full build).
3. **Export ONLY `web3d-backend.offline.tar`, overwriting** the same-named file under `release-offline\backend\images\`.
4. Also copy the latest delivery config (`docker-compose.offline.yml` / `database/` / `nginx/` / `deploy.bat` / `deploy.sh`) — cheap, no rebuild.

The other 7 base image tars (`minio` / `nginx-1.25` / `node` / `postgres-16` / `python-3.12` / `redis` / `opensplat`) + the two business tars `web3d-nginx` / `web3d-convert` are **NOT rebuilt and NOT overwritten**.

### 7.2 Replace the running backend container locally (two steps)

`deploy.bat` itself **does NOT build** images; it only `docker load`s tars + `docker compose up -d`.
To swap the running backend container locally, the order is:

```bat
build-backend-only.bat            # 1) build backend image from source -> overwrite web3d-backend.offline.tar
cd release-offline\backend
deploy.bat                        # 2) load new tar (auto-reload on fingerprint change) + recreate backend container
```

- Running only `deploy.bat` (without building first) loads the **old tar** → backend stays unchanged.
- `deploy.bat` skips `docker load` for unchanged tars by the SHA256 fingerprint of `manifest.json`, so re-runs **do NOT reload** the 7 base images again.
- Same on the customer side: get the new `web3d-backend.offline.tar` → overwrite the same-named file → `deploy.bat --stop` → `deploy.bat`.

### 7.3 Hard rules

- Offline image tar filenames are fixed; `docker save -o` overwrites as a whole, it never creates numbered copies (e.g. `web3d-backend (1).tar`).
- After changing backend code: **verify locally with `build-backend-only` + `deploy` first, then ship to the customer** (customer is zero-config: just overwrite the tar + `deploy.bat`).
- After upgrading the backend image, the production data volume is preserved and never overwritten (`docker compose down` keeps volumes).

---

## 🤝 Community & Support

We don't have a public GitHub Discussions community yet, but you're welcome to reach out through the channels below for help, feedback, or the latest project updates.

### Feedback & Issues

- Found a bug or have a feature request? Please submit it via [GitHub Issues](https://github.com/wlewer/web3D/issues) with reproduction steps and environment details.
- For business cooperation or private deployment inquiries, please contact us via Enterprise WeChat assistant.

### Contact Us

| Enterprise WeChat Assistant | WeChat Official Account |
|:---|:---|
| Scan to add the assistant and join the tech exchange group | Scan to follow for product updates and tutorials |
| ![Enterprise WeChat Assistant](docs/mobile-ui-designs/企业微信.png) | ![WeChat Official Account](docs/mobile-ui-designs/企业公众号.jpg) |

> 💡 **Tip**: The Enterprise WeChat assistant processes group join requests during working hours. Please include "Web3D Tech Exchange" in your request note.

---

## 📜 License

MIT License

---

*Last updated: 2026-11-15*

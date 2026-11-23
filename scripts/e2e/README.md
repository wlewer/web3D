# E2E smoke (Playwright)

Prereqs: backend on `:8000`, frontend on `:5173`, dedicated P1b test scene exists.
Run from repo root:

```bash
ADMIN_PASS=*** node scripts/e2e/p1b-smoke.mjs
```

Env overrides: `BASE`, `API`, `SCENE_ID`, `ADMIN_USER`, `ADMIN_PASS`.
The script checks: scene load, full-body coverage 3/3, clip switch, 1080p QC pass, zero page errors.
It does NOT run the slow 480-frame pack (use the in-app "1080p 打包" for that).

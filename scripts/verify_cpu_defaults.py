#!/usr/bin/env python3
"""Zero-param acceptance check for the CPU 960p/1000-step default recipe.

Mints a local admin JWT (dev only), POSTs /generation/opensplat/cpu-native with
only `import_uid`, waits for completion, then asserts the produced run actually
used the standardized defaults and reached the documented quality envelope.

Usage:
  .venv312/Scripts/python.exe scripts/verify_cpu_defaults.py orbit_f16a044b [--wait 2400]

Exit 0 = all checks pass; 1 = assertion failed; 2 = run failed/timeout.
Never prints the token.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
BASE = "http://127.0.0.1:8000"


def mint_token() -> str:
    # Backend runs with cwd=backend so it loads backend/.env (SECRET_KEY);
    # replicate that here, otherwise the token is signed with the default key.
    from dotenv import load_dotenv
    load_dotenv(ROOT / "backend" / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.core.security import create_access_token
    return create_access_token({"sub": "f678f785-d65a-4b02-a841-f4ae026f3d8a", "username": "admin"})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("import_uid", nargs="?", default="")
    ap.add_argument("--attach", default="", help="attach to an in-flight opensplat_cpu_* uid instead of POSTing")
    ap.add_argument("--wait", type=int, default=2400)
    ap.add_argument("--min-psnr", type=float, default=32.0)
    args = ap.parse_args()

    tok = mint_token()
    h = {"Authorization": f"Bearer {tok}"}
    with httpx.Client(base_url=BASE, timeout=60, trust_env=False) as c:
        if args.attach:
            uid = args.attach
            print(f"attach uid={uid}")
        else:
            r = c.post("/api/v1/generation/opensplat/cpu-native",
                       data={"import_uid": args.import_uid}, headers=h)
            print(f"POST -> {r.status_code}")
            if r.status_code != 200:
                print(r.text[:500])
                return 2
            uid = (r.json().get("data") or {}).get("uid") or r.json().get("uid")
            print(f"uid={uid}")

        t0 = time.time()
        last = ""
        s = {}
        while time.time() - t0 < args.wait:
            j = c.get(f"/api/v1/experimental/task/{uid}", headers=h).json()
            s = (j.get("data") if isinstance(j.get("data"), dict) else j) or {}
            line = f"{s.get('status')} {s.get('progress')}% {s.get('step_info') or ''}"
            if line != last:
                print(line, flush=True)
                last = line
            if s.get("status") in ("completed", "failed"):
                break
            time.sleep(20)
        if s.get("status") != "completed":
            print(f"RUN FAILED: {s.get('message')}")
            return 2

    meta_path = ROOT / "models" / "opensplat" / f"{uid}.meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    env = (meta.get("telemetry") or {}).get("env") or {}
    sa = env.get("script_args") or {}
    tel = meta.get("telemetry") or {}
    seed = ((tel.get("data") or {}).get("seed") or {})
    timing = tel.get("timing") or {}
    dens = tel.get("densify") or {}
    res = tel.get("resources") or {}
    ev = meta.get("holdout_eval") or {}
    quality = meta.get("quality") or {}

    checks = []

    def add(name, ok, detail):
        checks.append((name, ok, detail))
        print(f"{'PASS' if ok else 'FAIL'} {name}: {detail}")

    add("api defaults iters=1000", sa.get("iters") == 1000, f"iters={sa.get('iters')}")
    add("api defaults res=960", sa.get("res") == 960, f"res={sa.get('res')}")
    add("api defaults densify_until=800", sa.get("densify_until") == 800, f"densify_until={sa.get('densify_until')}")
    add("final_step=1000", (meta.get("final_step") or 0) == 1000, f"final_step={meta.get('final_step')}")
    add("downscales=1 (no upscaling)", meta.get("num_downscales") == 1, f"num_downscales={meta.get('num_downscales')}")
    add("seed=mask-hull", seed.get("source") == "mask-hull", f"seed={seed.get('source')} pts={seed.get('points')}")
    add("densify capped <200k", (dens.get("max_total") or 0) < 200000, f"max_total={dens.get('max_total')}")
    add("psnr >= %.1f" % args.min_psnr, (ev.get("psnr") or 0) >= args.min_psnr, f"psnr={ev.get('psnr')}")
    add("ssim >= 0.97", (ev.get("ssim") or 0) >= 0.97, f"ssim={ev.get('ssim')}")
    add("no stage failure", not meta.get("failure"), f"failure={meta.get('failure')}")
    add("steps/sec plausible", (timing.get("steps_per_sec_avg") or 0) >= 1.0, f"sps={timing.get('steps_per_sec_avg')}")
    add("rss < 8GB", (res.get("rss_peak_mb") or 0) < 8000, f"rss_peak_mb={res.get('rss_peak_mb')}")

    print(f"SUMMARY psnr={ev.get('psnr')} ssim={ev.get('ssim')} verts={quality.get('vertices')} "
          f"densify_max={dens.get('max_total')} elapsed={timing.get('elapsed_sec')}s "
          f"rss_peak={res.get('rss_peak_mb')}MB sps={timing.get('steps_per_sec_avg')}")
    bad = [n for n, ok, _ in checks if not ok]
    print("VERDICT", "PASS" if not bad else f"FAIL({', '.join(bad)})")
    return 0 if not bad else 1


if __name__ == "__main__":
    raise SystemExit(main())

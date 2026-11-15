# -*- coding: utf-8 -*-
"""孤儿进程判定：只清"父进程已死"的自家进程；普通浏览器/存活子进程绝不碰。"""
import time

from app.services import proc_guard as pg

NOW = time.time()
REPO = "d:\hbuilderprojects\web3d"


def _p(pid, ppid, name, cmd, age=600, rss=100 * 1048576):
    return {"pid": pid, "ppid": ppid, "name": name, "cmd": cmd,
            "create_time": NOW - age, "rss": rss}


def test_splat_child_with_dead_parent_is_orphan():
    procs = [_p(1001, 9999, "node.exe", "node .../splat-transform/bin/cli.mjs -i a.ply")]
    hits = pg.classify(procs, live={1001}, repo=REPO, now=NOW)
    assert len(hits) == 1 and "父进程" in hits[0]["reason"]


def test_splat_child_with_live_parent_is_kept():
    procs = [_p(1002, 5000, "node.exe", "node .../splat-transform/bin/cli.mjs")]
    assert pg.classify(procs, live={1002, 5000}, repo=REPO, now=NOW) == []


def test_user_browser_never_touched():
    procs = [_p(1003, 1, "chrome.exe", '"C:/Program Files/Google/Chrome/chrome.exe" --type=renderer')]
    assert pg.classify(procs, live={1003}, repo=REPO, now=NOW) == []


def test_probe_headless_orphan_detected():
    procs = [_p(1004, 9998, "chrome.exe",
                'chrome.exe --headless --user-data-dir=C:/Temp/playwright_chromiumdev_profile-abc')]
    hits = pg.classify(procs, live={1004}, repo=REPO, now=NOW)
    assert len(hits) == 1 and "探针" in hits[0]["reason"]


def test_young_process_not_touched():
    procs = [_p(1005, 9997, "node.exe", "node .../splat-transform/cli.mjs", age=10)]
    assert pg.classify(procs, live={1005}, repo=REPO, now=NOW) == []


def test_repo_script_child_orphan():
    procs = [_p(1006, 9996, "node.exe", f"node {REPO}\scripts\serve.mjs 8090")]
    hits = pg.classify(procs, live={1006}, repo=REPO, now=NOW)
    assert len(hits) == 1

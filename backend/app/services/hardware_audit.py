"""Real hardware audit for the training-settings one-click panel.

Windows facts (CPU/RAM/GPU/disks) + WSL facts (nproc/memory/swap/GPU/toolkit)
+ the WSL VHDX location/size. Cached briefly because WSL probes cost 1-3s.
"""
from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import time
from pathlib import Path

_CACHE = {"t": 0.0, "data": {}}
_TTL = 300.0


def _run(cmd: list[str], timeout: float = 10.0) -> str:
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=timeout)
        out = (p.stdout or b"") + (p.stderr or b"")
        return out.decode("utf-8", "replace").replace("\x00", "").strip()
    except Exception:
        return ""


def _ps_json(script: str, timeout: float = 10.0):
    raw = _run(["powershell", "-NoProfile", "-Command", script], timeout)
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def _cpu() -> dict:
    name = ""
    cores = logical = None
    try:
        import psutil  # type: ignore
        cores = psutil.cpu_count(logical=False)
        logical = psutil.cpu_count(logical=True)
    except Exception:
        pass
    cpu = _ps_json("Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json -Compress")
    if isinstance(cpu, dict):
        name = str(cpu.get("Name") or "").strip()
        cores = int(cpu.get("NumberOfCores") or cores or 0) or cores
        logical = int(cpu.get("NumberOfLogicalProcessors") or logical or 0) or logical
    name = name or platform.processor() or "unknown"
    logical = logical or os.cpu_count() or 0
    cores = cores or max(1, logical // 2)
    return {"name": name, "cores": cores, "logical": logical}


def _ram_gb() -> float:
    try:
        import psutil  # type: ignore
        return round(psutil.virtual_memory().total / (1024 ** 3), 1)
    except Exception:
        mem = _ps_json("Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory | ConvertTo-Json -Compress")
        try:
            return round(int((mem or {}).get("TotalPhysicalMemory") or 0) / (1024 ** 3), 1)
        except Exception:
            return 0.0


def _gpus() -> list[dict]:
    gpus: list[dict] = []
    raw = _run(["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"], timeout=8)
    for line in raw.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 3:
            try:
                gpus.append({"name": parts[0], "vram_mb": int(float(parts[1])), "driver": parts[2], "vendor": "nvidia"})
            except Exception:
                pass
    win = _ps_json("Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress")
    rows = win if isinstance(win, list) else ([win] if isinstance(win, dict) else [])
    for r in rows:
        nm = str(r.get("Name") or "")
        if not nm or any(nm == g["name"] for g in gpus):
            continue
        if any(x in nm for x in ("MuMu", "Virtual Display")):
            continue
        try:
            mb = int(int(r.get("AdapterRAM") or 0) / (1024 ** 2))
        except Exception:
            mb = 0
        gpus.append({"name": nm, "vram_mb": mb, "driver": str(r.get("DriverVersion") or ""), "vendor": "other"})
    return gpus


def _wsl() -> dict:
    distro = "Ubuntu-24.04"
    out = _run(["wsl", "-d", distro, "-e", "bash", "-c",
                "nproc; free -m | sed -n '1,3p'; command -v nvcc || true; uname -r; test -e /dev/dxg && echo DXG_OK"],
               timeout=45)
    res = {"distro": distro, "nproc": None, "memory_mb": None, "swap_mb": None,
           "gpu_visible": False, "gpu": "", "cuda_toolkit": False, "version": "", "kernel": ""}
    for line in out.splitlines():
        s = line.strip()
        if re.fullmatch(r"\d+", s) and res["nproc"] is None:
            res["nproc"] = int(s)
        elif s.startswith("Mem:"):
            nums = re.findall(r"\d+", s)
            if nums:
                res["memory_mb"] = int(nums[0])
        elif s.startswith("Swap:"):
            nums = re.findall(r"\d+", s)
            if nums:
                res["swap_mb"] = int(nums[0])
        elif "NVIDIA" in s or "GeForce" in s:
            res["gpu_visible"] = True
            res["gpu"] = s
        elif s.endswith("nvcc") or "/nvcc" in s:
            res["cuda_toolkit"] = True
        elif "microsoft-standard" in s or re.match(r"^\d+\.\d+\.\d+", s):
            res["kernel"] = s
        elif s == "DXG_OK":
            res["gpu_visible"] = True
            res["gpu"] = "/dev/dxg"
    ver = _run(["wsl", "--version"], timeout=8)
    m = re.search(r"(\d+\.\d+\.\d+\.\d+)", ver)
    res["version"] = m.group(1) if m else ""
    res["probe_ok"] = bool(res["nproc"] and res["memory_mb"])
    return res


def _image_available(image: str) -> bool:
    try:
        p = subprocess.run(
            ["docker", "images", "-q", image],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=15,
        )
        return p.returncode == 0 and bool((p.stdout or "").strip())
    except Exception:
        return False


def _docker_runtimes() -> dict:
    """Docker daemon + CPU/GPU 训练镜像是否就绪。"""
    version = ""
    daemon_ok = False
    try:
        p = subprocess.run(
            ["docker", "version", "--format", "{{.Server.Version}}"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=15,
        )
        daemon_ok = p.returncode == 0
        version = (p.stdout or "").strip()
    except Exception:
        pass
    cpu_image = os.getenv("OPENSPLAT_IMAGE", "opensplat:cpu")
    gpu_image = os.getenv("OPENSPLAT_GPU_IMAGE", "opensplat:cuda")
    colmap_cpu = os.getenv("COLMAP_IMAGE", "colmap:cpu")
    colmap_gpu = os.getenv("COLMAP_GPU_IMAGE", "colmap:cuda")
    cpu_ok = daemon_ok and _image_available(cpu_image) and _image_available(colmap_cpu)
    gpu_ok = daemon_ok and _image_available(gpu_image) and _image_available(colmap_gpu)
    def reason(ok: bool, images: list[str]) -> str:
        if not daemon_ok:
            return "Docker daemon 未连接"
        if not ok:
            return "缺少镜像: " + ", ".join(images)
        return ""
    return {
        "docker_cpu": {
            "available": cpu_ok, "mode": "docker", "device": "cpu",
            "images": [cpu_image, colmap_cpu], "docker_version": version,
            "reason": reason(cpu_ok, [cpu_image, colmap_cpu]),
        },
        "docker_gpu": {
            "available": gpu_ok, "mode": "docker", "device": "gpu",
            "images": [gpu_image, colmap_gpu], "docker_version": version,
            "reason": reason(gpu_ok, [gpu_image, colmap_gpu]),
        },
    }


def _native_runtime(wsl: dict) -> dict:
    """WSL 本机原生 CPU（仅 Windows 开发机；只接受录制棚 known-pose 导入包）。"""
    root = Path(__file__).resolve().parents[3]
    script = root / "scripts" / "native_cpu_train.sh"
    is_windows = platform.system().lower() == "windows"
    probe_ok = bool(wsl.get("probe_ok"))
    script_ok = script.is_file()
    available = is_windows and probe_ok and script_ok
    if not is_windows:
        reason = "仅 Windows/WSL 开发机可用；Docker 用户请用 Docker CPU"
    elif not probe_ok:
        reason = f"WSL 发行版 {wsl.get('distro') or 'Ubuntu-24.04'} 未探测到"
    elif not script_ok:
        reason = "缺少 scripts/native_cpu_train.sh"
    else:
        reason = ""
    return {
        "native_wsl": {
            "available": available, "mode": "native_wsl", "device": "cpu",
            "distro": wsl.get("distro") or "Ubuntu-24.04",
            "scope": "known_poses_import_only",
            "reason": reason,
        }
    }


def _vhdx_info() -> dict:
    info = {"ubuntu_path": "", "ubuntu_gb": None, "docker_data_path": "", "docker_data_gb": None}
    try:
        import winreg
        root = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Lxss")
        i = 0
        while True:
            try:
                name = winreg.EnumKey(root, i)
                i += 1
            except OSError:
                break
            sub = winreg.OpenKey(root, name)
            try:
                distro, _ = winreg.QueryValueEx(sub, "DistributionName")
                base, _ = winreg.QueryValueEx(sub, "BasePath")
            except OSError:
                continue
            if str(distro).lower().startswith("ubuntu"):
                p = str(base).replace("\\\\?\\", "") + r"\ext4.vhdx"
                info["ubuntu_path"] = p
                try:
                    info["ubuntu_gb"] = round(Path(p).stat().st_size / (1024 ** 3), 2)
                except Exception:
                    pass
    except Exception:
        pass
    for p in (Path(r"D:\docker\DockerDesktopWSL\disk\docker_data.vhdx"),
              Path(r"C:\ProgramData\DockerDesktop\vm-data\DockerDesktopWSL\disk\docker_data.vhdx")):
        if p.is_file():
            info["docker_data_path"] = str(p)
            info["docker_data_gb"] = round(p.stat().st_size / (1024 ** 3), 2)
            break
    return info


TOOLCHAIN_LINKS = {
    "docker": {
        "label": "Docker Desktop（官方下载）",
        "url": "https://www.docker.com/products/docker-desktop/",
        "note": "CPU/GPU 镜像运行与构建都依赖 Docker Desktop",
    },
    "wsl": {
        "label": "WSL2 安装（微软官方）",
        "url": "https://learn.microsoft.com/windows/wsl/install",
        "note": "Windows 上跑 Linux 镜像需要 WSL2",
    },
    "nvidia_driver": {
        "label": "NVIDIA 驱动（官方）",
        "url": "https://www.nvidia.com/en-us/drivers/",
        "note": "GPU 训练先安装匹配显卡的 NVIDIA 驱动",
    },
    "cuda_wsl": {
        "label": "CUDA on WSL（官方指南）",
        "url": "https://docs.nvidia.com/cuda/wsl-user-guide/index.html",
        "note": "WSL 直通 GPU / CUDA 的官方配置说明",
    },
    "nvidia_toolkit": {
        "label": "NVIDIA Container Toolkit（官方）",
        "url": "https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html",
        "note": "让 docker run --gpus all 可用的官方安装指南",
    },
    "opensplat": {
        "label": "OpenSplat 官方源码",
        "url": "https://github.com/pierotofy/OpenSplat",
        "note": "官方 Docker 构建章节见 README；本仓库镜像基于此源码",
    },
    "opensplat_docker": {
        "label": "OpenSplat Docker 构建说明",
        "url": "https://github.com/pierotofy/OpenSplat#docker-build",
        "note": "官方 docker build 参数与 CUDA/libtorch 说明",
    },
    "colmap": {
        "label": "COLMAP 官方安装/源码",
        "url": "https://colmap.github.io/install.html",
        "note": "colmap:cpu / colmap:cuda 镜像按官方源码与依赖构建",
    },
    "colmap_releases": {
        "label": "COLMAP Releases",
        "url": "https://github.com/colmap/colmap/releases",
        "note": "官方发布页；容器内也可用 apt 的 colmap",
    },
    "libtorch": {
        "label": "LibTorch 官方下载",
        "url": "https://pytorch.org/get-started/locally/",
        "note": "GPU 镜像需要与 CUDA 匹配的 LibTorch；CPU 镜像选 CPU 版",
    },
    "cuda_archive": {
        "label": "CUDA Toolkit 归档（官方）",
        "url": "https://developer.nvidia.com/cuda-toolkit-archive",
        "note": "按 Dockerfile.base 的 CUDA 版本下载本地安装包",
    },
}


def _docker_status() -> dict:
    exe = shutil.which("docker")
    if not exe:
        return {"available": False, "server": False, "version": "", "runtimes": [], "error": "未安装 Docker"}
    try:
        ver = subprocess.run(
            [exe, "version", "--format", "{{.Server.Version}}"],
            capture_output=True, text=True, timeout=6,
        )
        server = ver.returncode == 0 and bool((ver.stdout or "").strip())
        runtimes: list[str] = []
        if server:
            info = subprocess.run(
                [exe, "info", "--format", "{{json .Runtimes}}"],
                capture_output=True, text=True, timeout=6,
            )
            raw = (info.stdout or "").strip()
            if info.returncode == 0 and raw:
                try:
                    runtimes = sorted(json.loads(raw).keys())
                except Exception:
                    runtimes = []
        return {
            "available": True,
            "server": server,
            "version": (ver.stdout or "").strip(),
            "runtimes": runtimes,
            "error": "" if server else "Docker 已安装但服务未启动",
        }
    except Exception as exc:
        return {"available": True, "server": False, "version": "", "runtimes": [], "error": str(exc)[:160]}


def _docker_images(docker: dict, names: list[str]) -> dict:
    out = {name: {"present": False, "size": ""} for name in names}
    if not docker.get("server"):
        for item in out.values():
            item["error"] = docker.get("error") or "Docker 未运行"
        return out
    try:
        proc = subprocess.run(
            ["docker", "images", "--format", "{{.Repository}}:{{.Tag}}|{{.Size}}"],
            capture_output=True, text=True, timeout=10,
        )
        rows = {}
        for line in (proc.stdout or "").splitlines():
            if "|" in line:
                name, size = line.split("|", 1)
                rows[name.strip()] = size.strip()
        for name in names:
            if name in rows:
                out[name] = {"present": True, "size": rows[name]}
    except Exception as exc:
        for item in out.values():
            item["error"] = str(exc)[:160]
    return out


def _toolchain(hw: dict) -> dict:
    root = Path(__file__).resolve().parents[3]
    docker = _docker_status()
    cpu_images = ["colmap:cpu", "opensplat:cpu"]
    gpu_images = ["colmap:cuda", "opensplat:cuda"]
    images = _docker_images(docker, cpu_images + gpu_images)
    native = (root / "scripts" / "train_cpu_from_import.py").is_file()
    native_wsl = (hw.get("runtimes") or {}).get("native_wsl") or {}
    nvidia = [g for g in (hw.get("gpus") or []) if g.get("vendor") == "nvidia"]
    vram = max([int(g.get("vram_mb") or 0) for g in nvidia] or [0])
    gpu_runtime = "nvidia" in (docker.get("runtimes") or [])
    missing_cpu = [n for n in cpu_images if not images[n]["present"]]
    missing_gpu = [n for n in gpu_images if not images[n]["present"]]
    reasons = []
    if not nvidia:
        reasons.append("未检测到 NVIDIA 显卡/驱动")
    if not docker.get("server"):
        reasons.append(docker.get("error") or "Docker 未运行")
    if nvidia and docker.get("server") and not gpu_runtime:
        reasons.append("Docker 未配置 NVIDIA runtime（需 NVIDIA Container Toolkit）")
    if missing_gpu:
        reasons.append("缺少 GPU 镜像：" + ", ".join(missing_gpu))
    gpu_ready = bool(nvidia and docker.get("server") and gpu_runtime and not missing_gpu)
    cpu_docker_ready = bool(docker.get("server") and not missing_cpu)
    return {
        "docker": docker,
        "images": images,
        "native_cpu": {"present": native, "path": "scripts/train_cpu_from_import.py"},
        "native_wsl": native_wsl,
        "cpu_docker": {"ready": cpu_docker_ready, "missing": missing_cpu},
        "gpu": {
            "ready": gpu_ready,
            "high_res": gpu_ready and vram >= 12000,
            "nvidia": bool(nvidia),
            "runtime": gpu_runtime,
            "vram_mb": vram,
            "reasons": reasons,
        },
        "cpu_ready": bool(native or native_wsl.get("available") or cpu_docker_ready),
        "links": TOOLCHAIN_LINKS,
        "build_files": [
            "vendors/openSplat/Dockerfile.cpu",
            "vendors/openSplat/Dockerfile.cuda-local",
            "vendors/openSplat/Dockerfile.base",
            "vendors/openSplat/validation/Dockerfile.colmap.cpu",
        ],
    }


def recommend_config(hw: dict) -> dict:
    cpu = hw.get("cpu") or {}
    wsl = hw.get("wsl") or {}
    logical = int(cpu.get("logical") or 8)
    threads = 6 if logical >= 8 else max(2, int(cpu.get("cores") or 4))
    mem_gb = (int(wsl.get("memory_mb") or 0) / 1024) if wsl.get("memory_mb") else 10.0
    max_iters = 2000 if mem_gb >= 11.5 else 1500
    vram = max([int(g.get("vram_mb") or 0) for g in (hw.get("gpus") or [])] or [0])
    gpu_training = bool(wsl.get("gpu_visible") and vram >= 12000)
    return {
        "threads": threads,
        "res": 960,
        "iters_24v": 1000,
        "iters_48v": 1500,
        "max_iters": max_iters,
        "densify_until": 800,
        "gpu_training": gpu_training,
        "gpu_hd_reason": "" if gpu_training else f"GPU {vram}MB 不足 12GB 或 WSL 未直通；仅用于显示/预览",
        "notes": ([
            f"WSL {round(mem_gb,1)}GB：{'允许 2000 步' if max_iters >= 2000 else '2000 步会 thrash，默认 1500'}",
            "训练串行；录制与训练尽量不并发",
            "960p 是当前 CPU 预览档，不是 1080p/2K 商用",
        ] if wsl.get("memory_mb") else [
            "WSL 探针未完成，按默认 10GB 评估；再点一次可刷新",
            "训练串行；录制与训练尽量不并发",
            "960p 是当前 CPU 预览档，不是 1080p/2K 商用",
        ]),
    }


def get_hardware_audit(force: bool = False) -> dict:
    now = time.time()
    if not force and _CACHE["data"] and now - _CACHE["t"] < _TTL:
        return _CACHE["data"]
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = {
            "cpu": ex.submit(_cpu),
            "memory_gb": ex.submit(_ram_gb),
            "gpus": ex.submit(_gpus),
            "wsl": ex.submit(_wsl),
            "vhdx": ex.submit(_vhdx_info),
            "docker": ex.submit(_docker_runtimes),
        }
        def val(k, default):
            try:
                return futs[k].result()
            except Exception:
                return default
        hw = {
            "schema": "web3d-hardware-audit/v1",
            "cpu": val("cpu", {"name": "unknown", "cores": 0, "logical": 0}),
            "memory_gb": val("memory_gb", 0.0),
            "gpus": val("gpus", []),
            "wsl": val("wsl", {"distro": "Ubuntu-24.04"}),
            "vhdx": val("vhdx", {}),
            "disks": {
                "C": round(shutil.disk_usage("C:\\").free / (1024 ** 3), 1),
                "D": round(shutil.disk_usage("D:\\").free / (1024 ** 3), 1),
            },
        }
    runtimes = {}
    runtimes.update(val("docker", {}))
    runtimes.update(_native_runtime(hw.get("wsl") or {}))
    runtimes["default"] = "docker_cpu"
    hw["runtimes"] = runtimes
    hw["toolchain"] = _toolchain(hw)
    hw["recommended"] = recommend_config(hw)
    if hw.get("wsl", {}).get("probe_ok"):
        _CACHE.update({"t": now, "data": hw})
    else:
        _CACHE.update({"t": 0.0, "data": {}})
    return hw

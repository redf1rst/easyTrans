#!/usr/bin/env python3
"""轻译 (easyTrans) — 打包脚本

把运行扩展所需的文件打成 easyTrans-<version>.zip，并做完整性校验：
  * 打包前对所有 JS 跑 node --check
  * 校验 manifest / 常量 / README 里的版本号一致
  * 校验 zip 内文件与源码逐字节相同
  * 输出字节数与 SHA-256

开发预览文件（src/dev/*）不进发布包；同时移除页面里对预览桥的引用，
让发布包里的页面只走真实 chrome.* API。

用法：
  python scripts/build.py            # 输出到仓库上级目录
  python scripts/build.py --out DIR  # 指定输出目录
"""

import argparse
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
NODE = shutil.which("node") or "node"
PACKAGE_EXCLUDE_DIRS = {"src/dev"}
DEV_SCRIPT_TAG = '<script src="../dev/mock-bridge.js"></script>'


def read_version() -> str:
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    return manifest["version"]


def collect(version: str) -> list[str]:
    files = ["manifest.json", "README.md"]
    files += [
        f"icons/{name}"
        for name in ("16.png", "32.png", "48.png", "128.png", "logo.svg")
        if (ROOT / "icons" / name).exists()
    ]
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT).as_posix()
        if rel.startswith(tuple(f"{folder}/" for folder in PACKAGE_EXCLUDE_DIRS)):
            continue
        if not rel.startswith("src/"):
            continue
        if path.suffix.lower() not in (".js", ".css", ".html"):
            continue
        files.append(rel)
    return sorted(set(files))


def check_syntax(files: list[str]) -> None:
    for name in files:
        if not name.endswith(".js"):
            continue
        result = subprocess.run([NODE, "--check", str(ROOT / name)], capture_output=True, text=True)
        if result.returncode != 0:
            sys.exit(f"语法检查失败：{name}\n{result.stderr}")


def check_versions(version: str) -> None:
    constants = (ROOT / "src/common/constants.js").read_text(encoding="utf-8")
    assert f"version: '{version}'" in constants, "constants.js 里的 BRAND.version 与 manifest 不一致"
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert version in readme, "README 里没有出现当前版本号"


def strip_dev_bridge(text: str) -> str:
    lines = [line for line in text.splitlines() if DEV_SCRIPT_TAG not in line]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT.parent))
    args = parser.parse_args()

    version = read_version()
    files = collect(version)
    check_syntax(files)
    check_versions(version)

    out_dir = pathlib.Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    archive = out_dir / f"easyTrans-{version}.zip"

    with tempfile.TemporaryDirectory() as tmp:
        staging = pathlib.Path(tmp)
        entries: dict[str, bytes] = {}
        for name in files:
            source = ROOT / name
            data = source.read_bytes()
            if name.endswith(".html"):
                data = strip_dev_bridge(data.decode("utf-8")).encode("utf-8")
            (staging / name).parent.mkdir(parents=True, exist_ok=True)
            (staging / name).write_bytes(data)
            entries[name] = data

        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            for name in files:
                zf.write(staging / name, name)

        with zipfile.ZipFile(archive) as zf:
            assert zf.namelist() == files, "zip 内文件列表与预期不一致"
            for name in files:
                assert zf.read(name) == entries[name], f"zip 内容被破坏：{name}"
            assert json.loads(zf.read("manifest.json"))["version"] == version

    print(json.dumps({
        "archive": archive.name,
        "version": version,
        "files": len(files),
        "bytes": archive.stat().st_size,
        "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

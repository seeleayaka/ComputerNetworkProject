"""Build a local hand-in archive from a fixed list of project files."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
CORE = ("wire", "ipv4", "ppp", "kernel", "lan", "rip")
APP = ("index.html", "server.cjs", "ui.css", "design.html", "启动仿真后端.cmd",
       "network.js", "metrics.js", "model.js", "canvas.js", "inspect.js", "charts.js", "ui.js")
SAMPLES = ("campus.json", "teaching.json", "lan.json", "measurements.svg", "packets.csv")
TESTS = ("api.test.cjs", "metrics.test.cjs", "model.test.cjs", "network.test.cjs",
         "protocol.test.cjs", "server.test.cjs", "browser.cjs")
TOOLS = ("guide.cjs", "build.cjs", "record.cjs", "package.py")
ENTRY = "校园网仿真工作台.html"
PLAN = "项目计划书与核心设计.docx"
NOTES = "环境配置说明.txt"
VIDEO = "校园网仿真演示.mp4"
LAUNCH = "启动仿真后端.cmd"


def read_file(name):
    path = ROOT / name
    if not path.is_file() or path.is_symlink() or ROOT not in path.resolve().parents:
        raise ValueError(f"缺少工程文件 {name}")
    blob = path.read_bytes()
    if path.suffix in {".cmd", ".txt"}:
        return blob.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    return blob


def collect(video):
    files = [f"src/{name}.js" for name in CORE]
    files.extend(f"workbench/{name}" for name in APP)
    files.extend(f"workbench/examples/{name}" for name in SAMPLES)
    files.extend(["workbench/README.md", f"workbench/{NOTES}"])
    common = {name: read_file(name) for name in files}
    common[NOTES] = common[f"workbench/{NOTES}"]
    common[LAUNCH] = ('@echo off\r\nchcp 65001 >nul\r\n'
                      'call "%~dp0workbench\\启动仿真后端.cmd"\r\n'
                      'exit /b %errorlevel%\r\n').encode("utf-8")
    sources = dict(common)
    sources[PLAN] = read_file(f"workbench/{PLAN}" if (ROOT / "workbench" / PLAN).is_file() else PLAN)
    for folder, names in [("tests", TESTS), ("tools", TOOLS)]:
        for name in names:
            key = f"workbench/{folder}/{name}"
            sources[key] = read_file(key)

    release = dict(common)
    release[ENTRY] = read_file("dist/" + ENTRY)
    release["核心算法与代码导读.html"] = common["workbench/design.html"]
    release["标准实验曲线.svg"] = common["workbench/examples/measurements.svg"]
    if video:
        if not video.is_file() or video.suffix.lower() != ".mp4":
            raise ValueError("演示视频需要 MP4 文件")
        release[VIDEO] = video.read_bytes()
        if release[VIDEO][4:8] != b"ftyp":
            raise ValueError("演示视频文件头无效")
    return sources, release


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--video", type=Path)
    parser.add_argument("--name", default="学号+姓名")
    args = parser.parse_args()
    if not args.name or any(not (c.isalnum() or c in "+_-") for c in args.name):
        parser.error("文件夹名仅可使用汉字、字母、数字、加号、下划线和短横线")
    out = args.out.resolve()
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        parser.error("请选择尚不存在或为空的输出目录，以免覆盖已有实验")
    sources, release = collect(args.video)
    out.mkdir(parents=True, exist_ok=True)
    for key, blob in {**sources, **release}.items():
        path = out / key
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(blob)
    archive = out / (args.name + ".zip")
    contents = {}
    for folder, bundle in (("源程序", sources), ("可直接运行程序", release)):
        for name, blob in bundle.items():
            contents[f"{args.name}/{folder}/{name}"] = blob
    with ZipFile(archive, "x", ZIP_DEFLATED, compresslevel=8) as z:
        for key, data in sorted(contents.items()):
            z.writestr(key, data)
    with ZipFile(archive) as z:
        if z.testzip() or set(z.namelist()) != set(contents):
            raise RuntimeError("压缩包结构或校验异常")
        for key, data in contents.items():
            if z.read(key) != data:
                raise RuntimeError("压缩包比对失败 " + key)
    print(f"已校验 {len(sources)} 个源码目录文件和 {len(release)} 个运行目录文件。")
    print(archive)


if __name__ == "__main__":
    main()

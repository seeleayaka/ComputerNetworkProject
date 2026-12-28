"""Exercise the packager on temporary fixtures, without reading any real project data."""

import runpy
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from unittest.mock import Mock


SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "submission.py"
module = runpy.run_path(str(SCRIPT))
build = module["build"]
SHARED = (
    "Campus-RIP.pkt", "Campus-Failover.pkt", "Campus-Free.pkt", "Campus-Measure.pkt",
    "Campus-RIP-Teaching.pkt", "README.md", "BUILD.md", "环境配置说明.txt",
    "handbook.pdf", "handbook.html", "config/R1.txt", "config/R1-down.txt",
    "expansion/R5.txt", "expansion/README.md", "evidence/events.csv", "evidence/rip.md",
    "companion/index.html", "companion/app.js", "companion/style.css",
    "companion/assets/diagram.svg", "atlas/campus.png", "atlas/topology.svg",
)
SOURCE_ONLY = (
    "tools/submission.py", "tools/measure.cjs", "tests/test_submission.py",
    "tests/frames.test.cjs", "atlas/board.cjs",
)


class SubmissionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "样例工程"
        self.out = Path(temp.name) / "输出目录"
        for name in SHARED + SOURCE_ONLY:
            self.write(name)
        (self.root / "tools/submission.py").write_bytes(SCRIPT.read_bytes())

    def write(self, name):
        item = self.root / name
        item.parent.mkdir(parents=True, exist_ok=True)
        item.write_bytes(("测试 " + name).encode("utf-8"))

    def test_exact_trees_and_utf8(self):
        for name in ("Other.pkt", "unlisted/extra.js", "evidence/private.csv", "tests/__pycache__/old.py",
                     "tools/.env", "companion/.cache/app.js", "config/.secret.txt", "config/password.txt",
                     "companion/local.js", "tools/submission.pyc", "tests/test-results/page.cjs",
                     "atlas/screenshots/test.png", "atlas/desktop.ini", "companion/CON.js"):
            self.write(name)
        archive = build(self.root, self.out)
        self.assertEqual(archive.name, "学号+姓名.zip")
        expected = {"学号+姓名/源程序/" + f for f in SHARED + SOURCE_ONLY}
        expected.update("学号+姓名/可直接运行程序/" + f for f in SHARED)
        with zipfile.ZipFile(archive) as z:
            self.assertIsNone(z.testzip())
            self.assertCountEqual(z.namelist(), expected)
            for member in z.infolist():
                self.assertNotIn("\\", member.filename)
                self.assertTrue(member.flag_bits & 0x800)
                relative = PurePosixPath(member.filename).parts[2:]
                self.assertEqual(z.read(member), self.root.joinpath(*relative).read_bytes())

    def test_cli_with_explicit_name_and_external_working_directory(self):
        name = "编号+示例"
        subprocess.run(
            [sys.executable, "-B", str(self.root / "tools/submission.py"),
             "--name", name, "--out", str(self.out)],
            cwd=self.out.parent, check=True, capture_output=True,
        )
        with zipfile.ZipFile(self.out / (name + ".zip")) as z:
            self.assertTrue(all(path.startswith(name + "/") for path in z.namelist()))

    def test_unsafe_names_rejected_before_writing(self):
        for name in ("", " ", ".", "..", ".git", "a/b", "a\\b", "../abc", "C:abc", "X|Y",
                     "CON", "prN", "LPT2", "COM¹", "NUL.txt", "A.", "A ", "A\x00B", "A\nB",
                     "A／B", "ＣＯＮ", "示" * 90):
            with self.subTest(name=name), self.assertRaises(ValueError):
                build(self.root, self.out, name)
        self.assertFalse(self.out.exists())
        with self.assertRaises(ValueError):
            build(self.root, self.root / "out")

    def test_existing_package_not_overwritten(self):
        self.out.mkdir()
        existing = self.out / "学号+姓名.zip"
        existing.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            build(self.root, self.out)
        self.assertEqual(existing.read_bytes(), b"existing")

    def test_incomplete_delivery_never_published(self):
        for name in ("Campus-Free.pkt", "环境配置说明.txt", "handbook.pdf", "companion/index.html"):
            (self.root / name).unlink()
            with self.subTest(name=name), self.assertRaises((ValueError, FileNotFoundError)):
                build(self.root, self.out)
            self.assertFalse(self.out.exists())
            self.write(name)

    def test_symlinks_junctions_and_hidden_files(self):
        # Simulate Windows attributes even on hosts without permission to create symlinks.
        item = Mock()
        for mode, attributes in ((stat.S_IFLNK, 0), (stat.S_IFDIR, stat.FILE_ATTRIBUTE_REPARSE_POINT),
                                 (stat.S_IFREG, stat.FILE_ATTRIBUTE_HIDDEN), (stat.S_IFREG, stat.FILE_ATTRIBUTE_SYSTEM)):
            item.lstat.return_value = SimpleNamespace(st_mode=mode, st_file_attributes=attributes)
            self.assertFalse(module["safe_type"](item, stat.S_ISREG))
            self.assertFalse(module["safe_type"](item, stat.S_ISDIR))


if __name__ == "__main__":
    unittest.main()

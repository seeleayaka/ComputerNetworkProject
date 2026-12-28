"""Generate the two standalone v1 schemas, or compare without writing."""

import argparse
import json
from pathlib import Path

from .message import MESSAGE
from .project import Project

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts" / "v1"


def schemas():
    for name, model in (("project", Project.model_json_schema), ("message", MESSAGE.json_schema)):
        schema = {"$schema": "https://json-schema.org/draft/2020-12/schema", **model()}
        yield CONTRACTS / f"{name}.schema.json", json.dumps(schema, indent=2, ensure_ascii=False) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if a schema is missing or out of date.")
    check = parser.parse_args().check
    for path, content in schemas():
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != content:
                raise SystemExit(f"Regenerate {path.name} with python -m netsim.wire")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8", newline="\n")
        print(f"{'checked' if check else 'wrote'} {path.name}")


if __name__ == "__main__":
    main()

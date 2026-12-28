"""Show one profile or a project's node description. No Python source is run."""
import argparse
import json
from pathlib import Path

from . import catalog, describe_node


def main():
    parser = argparse.ArgumentParser(description="Inspect a single virtual device")
    parser.add_argument("item", nargs="?", help="host/switch/router/link, or node ID with --project")
    parser.add_argument("--project", type=Path)
    args = parser.parse_args()
    try:
        if args.project:
            if not args.item:
                parser.error("supply a node ID before --project")
            project = json.loads(args.project.read_text(encoding="utf-8-sig"))
            output = describe_node(project, args.item)
        else:
            profiles = catalog()
            if not args.item:
                output = profiles
            elif args.item == "link":
                output = profiles["link"]
            else:
                output = profiles["devices"][args.item]
    except (KeyError, OSError, ValueError, TypeError, AttributeError) as exc:
        parser.error(f"Unknown component or invalid project: {exc}")
    print(json.dumps(output, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

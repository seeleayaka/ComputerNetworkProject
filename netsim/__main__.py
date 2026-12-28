"""Entrypoint for the D1 offline check and local fixture server."""
import argparse
from multiprocessing import freeze_support


def main():
    parser = argparse.ArgumentParser(description="Network lab D1 contract tools")
    parser.add_argument("command", choices=("check", "serve"))
    args = parser.parse_args()
    if args.command == "check":
        from netsim.hardware import catalog
        from netsim.service.app import example_response, sample
        from netsim.wire import validate_project

        blank = sample("blank.project.json")
        validate_project(blank, for_run=False)
        lan3 = sample("lan3.project.json")
        validate_project(lan3)
        response = example_response(lan3, "smoke")
        if response["type"] != "run.completed":
            raise SystemExit("invalid fixture")
        print("D1 synthetic | devices:", ", ".join(catalog()["devices"]),
              "| events:", len(response["payload"]["events"]))
    else:
        import uvicorn
        from netsim.service.app import HOST, PORT, create_app
        from netsim.wire import LIMITS

        uvicorn.run(create_app(), host=HOST, port=PORT, workers=1, proxy_headers=False,
                    ws_max_size=LIMITS["maxInputBytes"], access_log=False)


if __name__ == "__main__":
    freeze_support()
    main()

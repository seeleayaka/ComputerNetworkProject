"""Read-only experiment presets and selection from a submitted replay."""
from netsim.extract import extract
from netsim.hardware import CONTRACTS
from netsim.wire import WireError, validate_experiment
from netsim.wire.files import read_json

from . import scenarios

PRESETS = {
    "arp": "ARP 查询本机和对端",
    "ethernet": "UDP 经 IPv4 和以太网往返编解码",
    "ppp": "UDP 经 IPv4 和 PPP 往返编解码",
    "fragments": "IPv4 分片按 3、1、2 到达",
}


def presets(selected=None):
    """Only fixed filenames in this installation. Templates reuse its reviewed library."""
    library = scenarios.standard_library(scenarios.directory())
    for name, title in PRESETS.items():
        if selected is not None and selected != name:
            continue
        path = CONTRACTS / "experiments" / f"{name}.experiment.json"
        if path.is_symlink() or not path.is_file():
            continue
        try:
            experiment = read_json(path)
            if not experiment.get("protocols", {}).get("programs"):
                if library is None:
                    continue
                experiment["protocols"] = library
            validate_experiment(experiment)
        except (WireError, AttributeError):
            continue
        yield name, title, experiment


def selection(body):
    if (not {"project", "message"} <= body.keys()
            or not body.keys() <= {"project", "message", "seq", "entry", "part"}):
        raise WireError(None, "请提交工程、回放和可选的调用位置")
    return extract(body["message"], body["project"], seq=body.get("seq"),
                   entry=body.get("entry"), part=body.get("part", "case"))

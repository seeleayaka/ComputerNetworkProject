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
    "line-peer": "物理层 · 曼彻斯特编码和解码",
    "ethernet-peer": "数据链路层 · 以太网成帧与校验",
    "ppp-peer": "数据链路层 · PPP 转义和还原",
    "ipv4-peer": "网络层 · IPv4 经路由器转发",
    "ipv4-pieces": "网络层 · IPv4 乱序分片重组",
    "udp-peer": "传输层 · UDP 端口和校验",
    "dns-peer": "应用层 · DNS 查询和应答",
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

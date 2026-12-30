"""Plan and inspect whole-network studies without executing submitted source."""
from copy import deepcopy
from dataclasses import asdict

from netsim.core.topology import assemble
from netsim.hardware.observe import verify_project
from netsim.wire import LIMITS, WireError, validate_message, validate_project, validate_study
from netsim.wire.calls import input_digest
from netsim.wire.common import check_size
from netsim.wire.study import MAX_ROWS, MAX_RULES

from .measures import check_scope, evaluate_rules, metrics_for
from .variables import variables


def _request(body, *keys):
    if not isinstance(body, dict) or set(body) != {"project", *keys}:
        raise WireError(None, "实验请求字段不完整或存在未知字段")
    project = body["project"]
    validate_project(project, for_run=False)
    return project


def catalog(body):
    project = _request(body)
    return dict(variables=[v.describe(project) for v in variables(project)],
                metrics=[dict(id=key, **asdict(spec)) for key, spec in metrics_for(project).items()],
                maxRows=MAX_ROWS, maxRules=MAX_RULES)


def _rows(project, study, selected=None):
    sweep = study.sweep
    values = sweep.values if sweep else [None]
    if selected is not None and (type(selected) is not int or not 0 <= selected < len(values)):
        raise WireError("/index", "请指定方案内的组号，首组编号为 0")
    variable = None
    if sweep:
        variable = next((v for v in variables(project) if v.id == sweep.variable), None)
        if variable is None:
            raise WireError("/study/sweep/variable", "当前工程没有这个对照变量，请检查场景或重新选择")
    for i, value in enumerate(values):
        if selected is not None and i != selected:
            continue
        row = variable.derive(project, value, i) if variable else deepcopy(project)
        try:
            _, warnings = assemble(row)
            check_scope(row, study.rules)
            check_size(dict(v=1, type="run.start", runId="x" * 128,
                            payload=dict(project=row, trusted=True)), LIMITS["maxInputBytes"])
        except WireError as problem:
            raise WireError(problem.path, f"第 {i + 1} 组：{problem.message}",
                            problem.code, problem.nodeId) from None
        yield dict(index=i, value=value, project=row, warnings=warnings)


def plan(body):
    project = _request(body, "study")
    study = validate_study(body["study"])
    # No partially valid plan can leave this function or start a worker.
    return dict(rows=list(_rows(project, study)))


def evaluate(body):
    project = _request(body, "study", "index", "message")
    study = validate_study(body["study"])
    index = body["index"]
    if type(index) is not int:
        raise WireError("/index", "组号必须为整数")
    row = next(_rows(project, study, selected=index))
    message = body["message"]
    if not isinstance(message, dict) or message.get("type") != "run.completed":
        raise WireError("/message", "只能判定完整的整网回放")
    validate_message(message)
    payload = message["payload"]
    recorded = payload.get("inputDigest")
    if study.sweep and not recorded:
        raise WireError("/message/payload/inputDigest", "批量对照需要能核对输入的新回放，请重新运行")
    if recorded is not None and recorded != input_digest(row["project"]):
        raise WireError("/message/payload/inputDigest", "回放与本组仿真输入不一致，请确认参数、程序版本及组号")
    verify_project(row["project"], payload)
    status, results = evaluate_rules(study, index, row["project"], payload)
    return dict(index=index, value=row["value"], runId=message["runId"], build=payload["build"],
                status=status, results=results)

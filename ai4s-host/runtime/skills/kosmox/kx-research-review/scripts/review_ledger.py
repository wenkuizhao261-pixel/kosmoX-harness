"""Create, check or seal a private structured peer-review ledger (Python 3.9+, stdlib)."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

EDIT = "originality importance audience soundness readability".split()
TECH = "advance mechanism design uncertainty reproduction clinical governance resource display clarity scope causality".split()
STATES = {"适用", "不适用", "材料不足"}


def blank(packet, reviewer):
    rows = lambda axes: {ax: {"state": "", "anchor": "", "finding": ""} for ax in axes}
    return {"packet": packet, "reviewer": reviewer, "scope": "", "materials_unavailable": [],
            "visibility": "", "central_claim": "", "editorial": rows(EDIT), "technical": rows(TECH),
            "strengths": [], "issues": []}


def req(ok, msg):
    if not ok:
        raise ValueError(msg)


def nonempty(obj, *keys):
    req(isinstance(obj, dict), "expected an object")
    for key in keys:
        req(isinstance(obj.get(key), str) and bool(obj[key].strip()), f"missing text: {key}")


def validate(obj):
    nonempty(obj, "packet", "reviewer", "scope", "visibility", "central_claim")
    req(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,39}", obj["reviewer"]), "invalid reviewer key")
    req(obj["visibility"] in ("互盲", "单人", "知情"), "declare actual visibility")
    for key in ("materials_unavailable", "strengths"):
        req(isinstance(obj.get(key), list) and all(isinstance(v, str) and v.strip() for v in obj[key]), key)
    for key, axes in (("editorial", EDIT), ("technical", TECH)):
        table = obj.get(key)
        req(isinstance(table, dict) and set(table) == set(axes), f"{key}: expected {', '.join(axes)}")
        for ax, row in table.items():
            nonempty(row, "state", "anchor", "finding")
            req(row["state"] in STATES, f"{key}.{ax}: invalid applicability")
    seen = set()
    req(isinstance(obj.get("issues"), list), "issues must be an array")
    for x in obj["issues"]:
        nonempty(x, "id", "axis", "severity", "reason", "claim_at", "evidence_at", "evidence_status", "concern", "close_if")
        req(x["id"].startswith(obj["reviewer"]+"-") and len(x["id"])>len(obj["reviewer"])+1 and x["id"] not in seen, "non-local or repeated issue ID")
        seen.add(x["id"])
        req(x["axis"] in TECH and obj["technical"][x["axis"]]["state"] != "不适用", f"{x['id']}: axis outside scope")
        req(x["severity"] in ("重大","次要") and type(x.get("blocking")) is bool, f"{x['id']}: invalid severity/blocking")
        req(not x["blocking"] or x["severity"] == "重大", f"{x['id']}: a minor issue cannot block")
        req(x["evidence_status"] in ("已定位","位置未能核实","材料不足"), f"{x['id']}: report evidence status")


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save_new(path, value):
    with path.open("x", encoding="utf-8") as f:
        f.write(json.dumps(value, ensure_ascii=False, indent=2)+"\n")


def seal(ledger, report):
    obj=load(ledger); validate(obj)
    req(report.read_text(encoding="utf-8-sig").strip(), "empty reviewer report")
    digest=lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
    return {"packet":obj["packet"],"reviewer":obj["reviewer"],"ledger_sha256":digest(ledger),"report_sha256":digest(report)}


def main():
    p=argparse.ArgumentParser(description=__doc__); sub=p.add_subparsers(dest="cmd",required=True)
    t=sub.add_parser("init"); t.add_argument("packet"); t.add_argument("reviewer"); t.add_argument("ledger",type=Path)
    t=sub.add_parser("check"); t.add_argument("ledger",type=Path)
    for action in ("seal","verify"):
        t=sub.add_parser(action); t.add_argument("ledger",type=Path); t.add_argument("report",type=Path); t.add_argument("receipt",type=Path)
    a=p.parse_args()
    if a.cmd=="init":save_new(a.ledger,blank(a.packet,a.reviewer))
    elif a.cmd=="check":validate(load(a.ledger))
    elif a.cmd=="seal":save_new(a.receipt,seal(a.ledger,a.report))
    else:req(load(a.receipt)==seal(a.ledger,a.report),"report, ledger or seal is no longer consistent")
    print(a.cmd+": OK")


if __name__=="__main__":
    try:main()
    except (OSError, KeyError, UnicodeError, ValueError, TypeError) as exc:
        print("ledger: "+str(exc), file=sys.stderr)
        sys.exit(1)

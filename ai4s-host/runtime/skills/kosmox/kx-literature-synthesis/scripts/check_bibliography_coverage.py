"""Audit a local UTF-8 BibTeX corpus against an explicit long-review date profile (stdlib only)."""
import argparse
from collections import Counter
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import sys

PROFILES = {"recent": 70, "fast": 60, "balanced": 40, "timeline": 0}


def balanced(s, i, end):
    """Scan a quoted or braced literal until the matching delimiter at top level."""
    start = i
    depth = 0
    while i < len(s):
        ch = s[i]
        if ch == "\\":
            i += 2
            continue
        if ch == end and depth == 0:
            return s[start:i], i + 1
        if ch == "{":
            depth += 1
        elif ch == "}":
            if depth == 0:
                raise ValueError("unmatched } in a literal")
            depth -= 1
        i += 1
    raise ValueError("unterminated BibTeX literal or directive")


def records(s):
    # Commented-out entries must not become evidence. Leading '%' lines are common in exports.
    s = re.sub(r"(?m)^[ \t]*%[^\n]*", "", s)
    header = re.compile(r"@(\w+)\s*([{(])")
    field = re.compile(r"([\w-]+)\s*=\s*")
    i = 0
    while i < len(s):
        m = header.search(s, i)
        if not m:
            if re.search(r"(?m)^\s*@", s[i:]):
                raise ValueError("unrecognized BibTeX directive")
            break
        kind, delim = m.groups()
        end = "}" if delim == "{" else ")"
        i = m.end()
        if kind.lower() in {"string", "comment", "preamble"}:
            _, i = balanced(s, i, end)
            continue
        key_match = re.match(r"\s*([^\s,{}()]+)\s*,\s*", s[i:])
        if not key_match:
            raise ValueError("missing citation key or comma near "+s[m.start():m.start()+45])
        key = key_match[1]; i += key_match.end(); fields = {}
        while True:
            while i < len(s) and (s[i].isspace() or s[i] == ","):
                i += 1
            if i >= len(s):
                raise ValueError(f"{key}: unclosed entry")
            if s[i] == end:
                i += 1
                break
            f = field.match(s, i)
            if not f:
                raise ValueError(f"{key}: unsupported field syntax at {s[i:i+32]!r}")
            name = f[1].lower(); i = f.end(); chunks = []
            while True:
                if i >= len(s):
                    raise ValueError(f"{key}: missing value for {name}")
                if s[i] in '{"':
                    value, i = balanced(s, i+1, "}" if s[i]=="{" else '"')
                else:
                    a = re.match(r"[^\s,#{}()]+", s[i:])
                    if not a:
                        raise ValueError(f"{key}: unsupported value for {name}")
                    value = a[0]; i += a.end()
                chunks.append(value)
                while i<len(s) and s[i].isspace(): i+=1
                if i >= len(s) or s[i] != "#":break
                i+=1
                while i<len(s) and s[i].isspace():i+=1
            if name in fields:raise ValueError(f"{key}: duplicate field {name}")
            fields[name]="".join(chunks).strip()
            if i>=len(s) or s[i] not in (",",end):raise ValueError(f"{key}: missing field delimiter")
        yield key, fields


def audit(data, args):
    end = args.end_year if args.end_year is not None else args.as_of.year
    start = args.start_year if args.start_year is not None else end-2
    minimum = PROFILES[args.profile] if args.min_window_percent is None else args.min_window_percent
    if (args.start_year is None)!=(args.end_year is None) or (args.profile=="recent" and args.start_year is None):
        raise ValueError("recent requires an explicit year window; supply both --start-year and --end-year")
    if not 1<=start<=end<=args.as_of.year or args.min_count<1 or not 0<=minimum<=100:
        raise ValueError("invalid window, minimum count, or window share")
    ids=set(); dois={}; years={}; duplicates=[]; invalid=[]
    for key, fields in records(data.decode("utf-8-sig")):
        if key in ids:
            duplicates.append([key,key]);continue
        ids.add(key)
        doi=re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)","",fields.get("doi","").strip().lower()).strip()
        if doi and doi in dois:
            duplicates.append([dois[doi],key]);continue
        if doi:dois[doi]=key
        yy=fields.get("year",""); dt=fields.get("date","")
        # Only numeric year or ISO-ish issued date, not macro names, access dates or prose in titles.
        match=re.fullmatch(r"(\d{4})(?:-\d{2}(?:-\d{2})?)?",dt)
        y=int(yy) if re.fullmatch(r"\d{4}",yy) else int(match[1]) if not yy and match else None
        if y is None or y<1 or y>args.as_of.year or (match and int(match[1])!=y):
            invalid.append(key)
        else:years[key]=y
    if not ids:raise ValueError("no BibTeX works")
    total=len(years)+len(invalid)
    hist=Counter(years.values()); inside=sum(start<=y<=end for y in years.values())
    current=hist[args.as_of.year]; check_current=args.profile in {"recent","fast"} and args.as_of.month>=4 and end==args.as_of.year
    fail=[]
    if duplicates:fail.append("duplicate_key_or_doi")
    if invalid:fail.append("unresolved_or_future_publication_year")
    if total<args.min_count:fail.append("minimum_count")
    if 100*inside < minimum*total:fail.append("window_share")
    if check_current and 100*current < 5*total:fail.append("current_year_share")
    return dict(status="needs_review" if fail else "targets_met", bibliography_sha256=hashlib.sha256(data).hexdigest(),
            profile=args.profile,as_of=args.as_of.isoformat(),window=[start,end],minimum_count=args.min_count,
            minimum_window_percent=minimum,minimum_current_year_percent=5 if check_current else None,
            unique_records=total,known_years=len(years),in_window=inside,in_current_year=current,
            years=dict(sorted(hist.items())),invalid_year_keys=invalid,duplicate_key_pairs=duplicates,failures=fail)


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("bibliography",type=Path);ap.add_argument("--profile",required=True,choices=PROFILES)
    ap.add_argument("--as-of",type=date.fromisoformat,default=date.today())
    ap.add_argument("--start-year",type=int);ap.add_argument("--end-year",type=int)
    ap.add_argument("--min-count",type=int,default=60);ap.add_argument("--min-window-percent",type=float)
    args=ap.parse_args()
    try:r=audit(args.bibliography.read_bytes(),args)
    except (OSError, ValueError) as exc:
        print(json.dumps({"status":"input_error","error":str(exc)},ensure_ascii=False));return 2
    print(json.dumps(r,indent=2,ensure_ascii=False));return int(bool(r["failures"]))


if __name__=="__main__":sys.exit(main())

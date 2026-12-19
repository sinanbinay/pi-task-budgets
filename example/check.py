"""Run in an empty scratch directory. Only uses the Python standard library."""
import json
import random
import sys
from pathlib import Path

def event(i, rev):
    return dict(id=i, rev=rev, category=["edit","sound","image","text"][(i+rev)%4],
                seconds=(i*13+9*rev)%175+1, share=(i+rev)%5!=0,
                status="pending" if (i+rev)%7==2 else "approved",
                deleted=(i+rev)%11==3, text=f"SYNTHETIC_MARKER_{i}_{rev}")

def expected():
    result = {"total": 0, "groups": {}}
    for i in range(1000):
        row = event(i, 2 if i < 400 else 1)
        if not row["share"] or row["deleted"] or row["status"] != "approved":
            continue
        result["total"] += 1
        group = result["groups"].setdefault(row["category"], {"count": 0, "seconds": 0})
        group["count"] += 1
        group["seconds"] += row["seconds"]
    return result

def fixture():
    rows = [event(i, rev) for i in range(1000) for rev in range(2 + (i < 400))]
    random.Random(414).shuffle(rows)
    return "".join(json.dumps(row)+"\n" for row in rows)

if __name__ == "__main__":
    data = Path("events.jsonl")
    summary = Path("summary.json")
    if sys.argv[1:] == ["create"]:
        if summary.exists():
            sys.exit("Use an empty directory")
        with data.open("x", encoding="utf-8") as f:
            f.write(fixture())
        print("Created 2,400 synthetic events")
    elif sys.argv[1:] == ["check"]:
        if data.read_text(encoding="utf-8") != fixture():
            sys.exit("Input changed")
        if json.loads(summary.read_text(encoding="utf-8")) != expected():
            sys.exit("Incorrect summary")
        print("PASS: 621 records, all group totals match, input unchanged")
    else:
        sys.exit("Use create or check")

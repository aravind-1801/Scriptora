#!/usr/bin/env python3
"""SCRIPTORA Phase 3 Human Expert Annotation Review CLI (stdlib Python 3.10+)."""
from __future__ import annotations
import csv, json, pathlib, argparse

ALLOWED_STATES = {
    "UNANNOTATED",
    "DRAFT_MACHINE_SUGGESTED",
    "PENDING_HUMAN_EXPERT_REVIEW",
    "ADJUDICATED_SECOND_REVIEWER",
    "GOLD_APPROVED",
}

def compute_cohen_kappa(pairs: list[tuple[str, str]]) -> float | None:
    if not pairs:
        return None
    labels = sorted({a for a, _ in pairs} | {b for _, b in pairs})
    n = len(pairs)
    po = sum(1 for a, b in pairs if a == b) / n
    pe = sum((sum(1 for a, _ in pairs if a == lbl) / n) * (sum(1 for _, b in pairs if b == lbl) / n) for lbl in labels)
    return 1.0 if pe >= 1.0 else round((po - pe) / (1.0 - pe), 4)

def main() -> None:
    ap = argparse.ArgumentParser(description="Inspect and advance Phase 3 human review queues safely.")
    ap.add_argument("--pilots", default="pilot_preservation_and_history.csv")
    args = ap.parse_args()
    p = pathlib.Path(args.pilots)
    with p.open("r", encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    print(json.dumps({"total_pilots": len(rows), "pending": sum(1 for r in rows if r["phase3_preserved_status"] == "PENDING_HUMAN_EXPERT_REVIEW")}, indent=2))

if __name__ == "__main__":
    main()

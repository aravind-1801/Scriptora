"""
SCRIPTORA — Separate Production XGBoost Training Pipeline (PROSE CC BY 4.0)

Trains a 4-class storyboard shot-size classifier (WS / MS / MCU / CU)
using strictly leakage-free screenplay-derived features.
Evaluates via Leave-One-Production-Out (LOPO) 3-fold cross-validation
and exports a portable JSON tree ensemble for pure-JS Node.js inference.

Raw PROSE files are NEVER copied into or committed to the SCRIPTORA repo.
"""
import argparse
import csv
import datetime
import hashlib
import json
import os
import re
from collections import Counter

import numpy as np
from sklearn.dummy import DummyClassifier
from sklearn.metrics import balanced_accuracy_score, classification_report, confusion_matrix, f1_score
import xgboost as xgb

CLASSES = ["WS", "MS", "MCU", "CU"]
CLASS_TO_IDX = {c: i for i, c in enumerate(CLASSES)}

LABEL_MAP = {
    # Wide / Long / Full Shot
    "WS": "WS", "Ws": "WS", "ws": "WS", "LS": "WS", "FS": "WS", "EWS": "WS",
    "全景": "WS", "全": "WS", "小全": "WS", "远景": "WS", "大远景": "WS", "远": "WS",
    # Medium Shot
    "MS": "MS", "ms": "MS", "中景": "MS", "中": "MS", "中景背影": "MS", "双人中景": "MS",
    # Medium Close-Up
    "MCU": "MCU", "mcu": "MCU", "近景": "MCU", "近": "MCU", "中近": "MCU",
    "中近景": "MCU", "中-近": "MCU", "过肩近景": "MCU",
    # Close-Up / Extreme Close-Up
    "CU": "CU", "cu": "CU", "ECU": "CU", "ecu": "CU",
    "特写": "CU", "脸部特写": "CU", "过肩特写": "CU", "大特写": "CU", "局部特写": "CU",
}

FEATURE_NAMES = [
    "text_length",
    "word_count",
    "dialogue_length",
    "action_length",
    "dialogue_ratio",
    "character_count",
    "has_dialogue",
    "is_interior",
]


def count_characters(raw: str) -> int:
    if not raw or not raw.strip():
        return 0
    parts = [p.strip() for p in re.split(r"[,，、/;；\s]+", raw.strip()) if p.strip()]
    return min(len(set(parts)), 20)


def detect_interior(scene_text: str) -> float:
    s = (scene_text or "").upper()
    if any(k in s for k in ["INT", "内景", "室内", "车内", "房间", "卧室", "办公室", "客厅", "厨房", "内"]):
        return 1.0
    return 0.0


def extract_features(scene_text: str, action_text: str, char_text: str, dialogue_text: str) -> list:
    a = (action_text or "").strip()
    d = (dialogue_text or "").strip()
    a_len = float(len(a))
    d_len = float(len(d))
    t_len = a_len + d_len
    combined = (a + " " + d).strip()
    # Token count works across both English words and Chinese characters (approx 1 unit per 2 CJK chars or word)
    cjk_chars = len(re.findall(r"[\u4e00-\u9fff]", combined))
    ascii_words = len(re.findall(r"[A-Za-z0-9]+", combined))
    w_count = float(ascii_words + round(cjk_chars / 2.0))
    d_ratio = d_len / max(t_len, 1.0)
    c_count = float(count_characters(char_text))
    has_d = 1.0 if d_len > 0 else 0.0
    is_int = detect_interior(scene_text)
    return [t_len, w_count, d_len, a_len, d_ratio, c_count, has_d, is_int]


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def parse_tree_json(tree_dict: dict) -> dict:
    """Compact XGBoost dump JSON node recursively for pure-JS evaluation."""
    if "leaf" in tree_dict:
        return {"l": float(tree_dict["leaf"])}
    split_feat = tree_dict["split"]
    if isinstance(split_feat, str) and split_feat.startswith("f"):
        fidx = int(split_feat[1:])
    else:
        fidx = FEATURE_NAMES.index(split_feat)
    children = {c["nodeid"]: c for c in tree_dict.get("children", [])}
    yes_id = tree_dict["yes"]
    no_id = tree_dict["no"]
    missing_id = tree_dict.get("missing", yes_id)
    return {
        "f": fidx,
        "t": float(tree_dict["split_condition"]),
        "y": parse_tree_json(children[yes_id]),
        "n": parse_tree_json(children[no_id]),
        "m": 0 if missing_id == yes_id else 1,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prose-dir", required=True)
    ap.add_argument("--out-model", required=True)
    ap.add_argument("--out-report", required=True)
    args = ap.parse_args()

    data_root = os.path.join(args.prose_dir, "data")
    X_list, y_list, groups = [], [], []
    excluded_reasons = Counter()
    total_rows = 0
    file_count = 0

    for prod in sorted(os.listdir(data_root)):
        sb_dir = os.path.join(data_root, prod, "storyboards-director")
        if not os.path.isdir(sb_dir):
            continue
        for fn in sorted(os.listdir(sb_dir)):
            if not fn.endswith(".csv"):
                continue
            file_count += 1
            with open(os.path.join(sb_dir, fn), "r", encoding="utf-8-sig", newline="") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    total_rows += 1
                    raw_label = (row.get("景别") or "").strip()
                    if not raw_label:
                        excluded_reasons["blank_label"] += 1
                        continue
                    canon = LABEL_MAP.get(raw_label)
                    if not canon:
                        excluded_reasons["ambiguous_or_rare_label"] += 1
                        continue
                    scene_txt = row.get("场景") or ""
                    action_txt = row.get("画面内容") or ""
                    char_txt = row.get("角色") or ""
                    dial_txt = row.get("台词") or row.get("中文台词") or ""
                    if not (action_txt.strip() or dial_txt.strip()):
                        excluded_reasons["empty_text"] += 1
                        continue
                    feats = extract_features(scene_txt, action_txt, char_txt, dial_txt)
                    X_list.append(feats)
                    y_list.append(CLASS_TO_IDX[canon])
                    groups.append(prod)

    X = np.array(X_list, dtype=np.float32)
    y = np.array(y_list, dtype=np.int32)
    g = np.array(groups)
    prods = sorted(set(groups))

    # Leave-One-Production-Out (LOPO) 3-fold evaluation
    xgb_params = dict(
        objective="multi:softprob",
        num_class=len(CLASSES),
        n_estimators=60,
        max_depth=3,
        learning_rate=0.08,
        subsample=0.85,
        colsample_bytree=0.85,
        min_child_weight=5,
        reg_lambda=2.0,
        random_state=42,
        n_jobs=2,
        eval_metric="mlogloss",
    )

    lopo_results = []
    all_y_true, all_y_pred, all_base_pred = [], [], []
    for held_out in prods:
        tr_mask = g != held_out
        te_mask = g == held_out
        X_tr, y_tr = X[tr_mask], y[tr_mask]
        X_te, y_te = X[te_mask], y[te_mask]

        base = DummyClassifier(strategy="most_frequent")
        base.fit(X_tr, y_tr)
        bp = base.predict(X_te)

        clf = xgb.XGBClassifier(**xgb_params)
        clf.fit(X_tr, y_tr)
        yp = clf.predict(X_te)

        xgb_mf1 = float(f1_score(y_te, yp, average="macro", zero_division=0))
        xgb_bal = float(balanced_accuracy_score(y_te, yp))
        base_mf1 = float(f1_score(y_te, bp, average="macro", zero_division=0))
        base_bal = float(balanced_accuracy_score(y_te, bp))

        lopo_results.append({
            "held_out_production": held_out,
            "train_n": int(tr_mask.sum()),
            "test_n": int(te_mask.sum()),
            "xgb_macro_f1": round(xgb_mf1, 4),
            "xgb_balanced_accuracy": round(xgb_bal, 4),
            "baseline_macro_f1": round(base_mf1, 4),
            "baseline_balanced_accuracy": round(base_bal, 4),
            "beats_baseline_f1": xgb_mf1 > base_mf1,
        })
        all_y_true.extend(y_te.tolist())
        all_y_pred.extend(yp.tolist())
        all_base_pred.extend(bp.tolist())

    overall_xgb_mf1 = float(f1_score(all_y_true, all_y_pred, average="macro", zero_division=0))
    overall_xgb_bal = float(balanced_accuracy_score(all_y_true, all_y_pred))
    overall_base_mf1 = float(f1_score(all_y_true, all_base_pred, average="macro", zero_division=0))
    overall_base_bal = float(balanced_accuracy_score(all_y_true, all_base_pred))
    cm = confusion_matrix(all_y_true, all_y_pred, labels=list(range(len(CLASSES)))).tolist()
    cls_rep = classification_report(all_y_true, all_y_pred, target_names=CLASSES, output_dict=True, zero_division=0)

    # Fit final production model on all cleaned PROSE shots
    final_clf = xgb.XGBClassifier(**xgb_params)
    final_clf.fit(X, y)
    booster = final_clf.get_booster()
    raw_dump = booster.get_dump(dump_format="json")
    trees = [parse_tree_json(json.loads(t)) for t in raw_dump]

    # Parity test vectors (first 5 samples)
    parity_samples = []
    probs_all = final_clf.predict_proba(X[:5])
    for i in range(5):
        parity_samples.append({
            "features": [float(round(v, 6)) for v in X[i].tolist()],
            "expected_probs": [float(round(v, 6)) for v in probs_all[i].tolist()],
        })

    schema_obj = {"feature_names": FEATURE_NAMES, "classes": CLASSES}
    schema_sha = sha256_bytes(json.dumps(schema_obj, sort_keys=True).encode("utf-8"))

    # Base score (default 0.5 logit -> 0.0 margin per class in multi:softprob when base_score=0.5/default)
    cfg_json = json.loads(booster.save_config())
    bs_raw = cfg_json["learner"]["learner_model_param"].get("base_score", "0.5")
    if isinstance(bs_raw, str) and bs_raw.startswith("["):
        base_scores = [float(x) for x in json.loads(bs_raw)]
    else:
        val = float(bs_raw)
        base_scores = [val] * len(CLASSES)

    artifact = {
        "model_id": "scriptora_prose_storyboard_shot_size_v1",
        "version": "1.0.0",
        "algorithm": "xgboost_classifier",
        "task": "storyboard_shot_size_multiclass",
        "dataset": {
            "name": "creDreams/PROSE",
            "url": "https://github.com/creDreams/PROSE",
            "license": "CC-BY-4.0",
            "attribution": "Copyright (c) 2026 The PROSE Authors — https://github.com/creDreams/PROSE (CC BY 4.0)",
            "episodes": file_count,
            "productions": prods,
            "total_raw_shots": total_rows,
            "usable_shots": int(len(y)),
            "excluded": dict(excluded_reasons),
            "class_counts": {CLASSES[i]: int((y == i).sum()) for i in range(len(CLASSES))},
        },
        "feature_names": FEATURE_NAMES,
        "classes": CLASSES,
        "feature_schema_sha256": schema_sha,
        "base_scores": base_scores,
        "num_class": len(CLASSES),
        "n_trees_total": len(trees),
        "trees": trees,
        "parity_samples": parity_samples,
        "trained_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "evaluation": {
            "cv_strategy": "leave_one_production_out_3_fold",
            "overall_xgb_macro_f1": round(overall_xgb_mf1, 4),
            "overall_xgb_balanced_accuracy": round(overall_xgb_bal, 4),
            "overall_baseline_macro_f1": round(overall_base_mf1, 4),
            "overall_baseline_balanced_accuracy": round(overall_base_bal, 4),
            "beats_baseline_macro_f1": overall_xgb_mf1 > overall_base_mf1,
            "lopo_folds": lopo_results,
            "confusion_matrix": cm,
        },
    }

    os.makedirs(os.path.dirname(args.out_model), exist_ok=True)
    art_bytes = json.dumps(artifact, separators=(",", ":")).encode("utf-8")
    with open(args.out_model, "wb") as f:
        f.write(art_bytes)
    art_sha = sha256_bytes(art_bytes)

    report = {
        "model_id": artifact["model_id"],
        "artifact_path": args.out_model,
        "artifact_bytes": len(art_bytes),
        "artifact_sha256": art_sha,
        "feature_schema_sha256": schema_sha,
        "dataset": artifact["dataset"],
        "evaluation": artifact["evaluation"],
        "classification_report": cls_rep,
        "xgboost_version": xgb.__version__,
    }
    os.makedirs(os.path.dirname(args.out_report), exist_ok=True)
    with open(args.out_report, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    print(json.dumps({
        "usable_shots": int(len(y)),
        "total_raw_shots": total_rows,
        "overall_xgb_macro_f1": round(overall_xgb_mf1, 4),
        "overall_base_macro_f1": round(overall_base_mf1, 4),
        "overall_xgb_bal_acc": round(overall_xgb_bal, 4),
        "overall_base_bal_acc": round(overall_base_bal, 4),
        "lopo_folds": lopo_results,
        "artifact_bytes": len(art_bytes),
        "artifact_sha256": art_sha,
        "feature_schema_sha256": schema_sha,
    }, indent=2))


if __name__ == "__main__":
    main()

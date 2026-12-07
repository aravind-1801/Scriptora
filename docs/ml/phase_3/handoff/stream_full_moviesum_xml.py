#!/usr/bin/env python3
"""Controlled text-aware XML recovery & streamer for all 1,800 MovieSum train.jsonl scripts (Research Only)."""
from __future__ import annotations

import html
import json
import pathlib
import re
import xml.etree.ElementTree as ET
from typing import Iterator

KNOWN_MOVIESUM_TAG_RE = re.compile(
    r"</?(?:script|scene|stage_direction|scene_description|character|parenthetical|dialogue)(?:\s+[^>]*)?\s*/?>",
    re.IGNORECASE,
)
VALID_XML_ENTITY_RE = re.compile(r"&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);")
ASCII_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _escape_literal_text_segment(segment: str) -> tuple[str, int]:
    """Escape literal <, >, and bare & outside valid XML tags without double-escaping valid entities."""
    escaped_brackets = segment.count("<") + segment.count(">")
    # Preserve existing valid XML entities using a temporary placeholder or single-pass regex
    parts: list[str] = []
    last = 0
    for m in VALID_XML_ENTITY_RE.finditer(segment):
        chunk = segment[last:m.start()]
        chunk = chunk.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        parts.append(chunk)
        parts.append(m.group(0))
        last = m.end()
    tail = segment[last:].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    parts.append(tail)
    return "".join(parts), escaped_brackets


def recover_moviesum_xml(raw_script: str) -> tuple[ET.Element | None, dict]:
    """Parse strict MovieSum XML; recover literal angle brackets outside known tags without destroying markup."""
    cleaned_ctrl = ASCII_CTRL_RE.sub("", raw_script or "")
    try:
        root = ET.fromstring(f"<root>{cleaned_ctrl}</root>")
        return root, {"status": "CLEAN", "error_category": None, "escaped_brackets": 0, "repairs_applied": 0}
    except ET.ParseError as first_err:
        # Text-aware tokenization: preserve exact known structural tags, escape text intervals only
        out: list[str] = []
        last = 0
        escaped_total = 0
        repairs = 0
        for m in KNOWN_MOVIESUM_TAG_RE.finditer(cleaned_ctrl):
            text_seg = cleaned_ctrl[last:m.start()]
            if text_seg:
                esc, cnt = _escape_literal_text_segment(text_seg)
                if esc != text_seg:
                    repairs += 1
                    escaped_total += cnt
                out.append(esc)
            out.append(m.group(0))
            last = m.end()
        tail_seg = cleaned_ctrl[last:]
        if tail_seg:
            esc, cnt = _escape_literal_text_segment(tail_seg)
            if esc != tail_seg:
                repairs += 1
                escaped_total += cnt
            out.append(esc)
        recovered_xml = "".join(out)
        try:
            root = ET.fromstring(f"<root>{recovered_xml}</root>")
            return root, {
                "status": "RECOVERED",
                "error_category": str(first_err).split(":")[0],
                "escaped_brackets": escaped_total,
                "repairs_applied": repairs,
            }
        except ET.ParseError as second_err:
            return None, {
                "status": "RECOVERY_REQUIRED",
                "error_category": f"POST_RECOVERY_PARSE_ERROR: {second_err}",
                "escaped_brackets": escaped_total,
                "repairs_applied": repairs,
            }


def extract_text_without_tags(raw_script: str) -> str:
    """Reference text extractor stripping only legitimate MovieSum tags and XML entities for preservation check."""
    no_tags = KNOWN_MOVIESUM_TAG_RE.sub("", ASCII_CTRL_RE.sub("", raw_script or ""))
    # Unescape XML 1.0 predefined entities & numeric character refs matching ElementTree behavior
    unesc = html.unescape(no_tags)
    return " ".join(unesc.split())


def stream_moviesum_train_dialogues(
    moviesum_train_jsonl: str | pathlib.Path,
    *,
    raise_on_unrecovered: bool = False,
) -> Iterator[dict]:
    path = pathlib.Path(moviesum_train_jsonl)
    with path.open("r", encoding="utf-8") as f:
        for row_idx, ln in enumerate(f, start=1):
            if not ln.strip():
                continue
            row = json.loads(ln)
            raw_xml = row.get("script", "")
            root, info = recover_moviesum_xml(raw_xml)
            if root is None:
                if raise_on_unrecovered:
                    raise ValueError(f"Row {row_idx} ({row.get('imdb_id')}): {info['error_category']}")
                continue
            for sc_idx, sc in enumerate(root.findall(".//scene")):
                cur_spk = "UNKNOWN"
                for child in sc:
                    tag = child.tag.lower()
                    txt = "".join(child.itertext()).strip()
                    if tag == "character" and txt:
                        cur_spk = txt
                    elif tag == "dialogue" and txt:
                        yield {
                            "imdb_id": row.get("imdb_id"),
                            "movie_name": row.get("movie_name"),
                            "scene_idx": sc_idx,
                            "character": cur_spk,
                            "dialogue": txt,
                            "usage_class": "RESEARCH_ONLY",
                            "xml_recovery_status": info["status"],
                        }


def audit_all_moviesum_train_rows(moviesum_train_jsonl: str | pathlib.Path) -> dict:
    """Audit all MovieSum train rows and verify text-content preservation across recovered records."""
    path = pathlib.Path(moviesum_train_jsonl)
    stats = {
        "total_rows": 0,
        "clean_rows": 0,
        "recovered_rows": 0,
        "recovery_required_rows": 0,
        "failed_rows": 0,
        "content_mismatch_rows": 0,
        "total_dialogues_extracted": 0,
        "recovered_ids": [],
        "recovery_required_ids": [],
        "error_categories": {},
    }
    with path.open("r", encoding="utf-8") as f:
        for row_idx, ln in enumerate(f, start=1):
            if not ln.strip():
                continue
            stats["total_rows"] += 1
            row = json.loads(ln)
            rec_id = row.get("imdb_id") or row.get("movie_name") or f"row_{row_idx}"
            raw_xml = row.get("script", "")
            root, info = recover_moviesum_xml(raw_xml)
            st = info["status"]
            if info["error_category"]:
                ec = info["error_category"]
                stats["error_categories"][ec] = stats["error_categories"].get(ec, 0) + 1
            if st == "CLEAN":
                stats["clean_rows"] += 1
            elif st == "RECOVERED":
                stats["recovered_rows"] += 1
                stats["recovered_ids"].append(rec_id)
            else:
                stats["recovery_required_rows"] += 1
                stats["failed_rows"] += 1
                stats["recovery_required_ids"].append({"id": rec_id, "error": info["error_category"]})
                continue

            # Content preservation assertion: compare whitespace-normalized text before/after XML recovery
            extracted_full = " ".join("".join(root.itertext()).split())
            expected_plain = extract_text_without_tags(raw_xml)
            if extracted_full != expected_plain:
                stats["content_mismatch_rows"] += 1

            for sc in root.findall(".//scene"):
                for ch in sc:
                    if ch.tag.lower() == "dialogue" and "".join(ch.itertext()).strip():
                        stats["total_dialogues_extracted"] += 1
    return stats

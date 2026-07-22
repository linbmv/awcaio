#!/usr/bin/env python3
"""Fetch Glory Press yearly devotionals and emit importable calendar JSON."""

from __future__ import annotations

import argparse
import calendar
import hashlib
import http.client
import json
import re
import ssl
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlencode


HOST = "www.glorypress.com"
INDEX_URL = f"https://{HOST}/devotional/faithandlifeOneYearBook.asp"
SOURCE_PATH = "/devotional/FaithAndLifeOneYearBook.asp"
ROBOTS_URL = f"https://{HOST}/robots.txt"
CALENDAR_YEAR = 2024
RIGHTS_NOTICE = "Copyright Glory Mission Center. All Rights Reserved."
USER_AGENT = "awcaio-devotional-import/1.0 (+https://github.com/linbmv/awcaio)"

ENGLISH_TITLE_REPAIRS = {
    (3, 1, 12): "Loved unto the End",
    (3, 5, 31): "Take Courage",
    (3, 12, 6): "Through, Not Engulfed",
}
ENGLISH_TITLE_REPAIR_SOURCE = (
    "https://archive.org/details/faithscheckbookd0000spur"
)


@dataclass(frozen=True)
class Book:
    book_id: int
    key: str
    name: str
    author: str
    file_name: str


BOOKS = {
    1: Book(1, "glorypress-hmgq", "荒漠甘泉", "考门", "glorypress-hmgq-calendar.json"),
    2: Book(2, "murray-devotional", "慕安德烈每日灵修", "慕安德烈", "murray-devotional-calendar.json"),
    3: Book(3, "faith-checkbook", "信心的支票簿", "司布真", "faith-checkbook-calendar.json"),
    4: Book(4, "spurgeon-morning", "司布真每日灵修（日）", "司布真", "spurgeon-morning-calendar.json"),
    5: Book(5, "spurgeon-evening", "司布真每日灵修（夜）", "司布真", "spurgeon-evening-calendar.json"),
}


class AnchoredTableParser(HTMLParser):
    """Extract the first table after one of the legacy page's anchors."""

    def __init__(self, anchor_name: str) -> None:
        super().__init__(convert_charrefs=True)
        self.anchor_name = anchor_name
        self.seen_anchor = False
        self.capturing = False
        self.done = False
        self.table_depth = 0
        self.current_row: list[str] | None = None
        self.current_cell: list[str] | None = None
        self.rows: list[list[str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "a" and attributes.get("name") == self.anchor_name:
            self.seen_anchor = True
            return
        if self.done:
            return
        if tag == "table" and self.seen_anchor:
            if not self.capturing:
                self.capturing = True
                self.table_depth = 1
            else:
                self.table_depth += 1
            return
        if not self.capturing:
            return
        if tag == "tr":
            self.current_row = []
        elif tag == "td":
            self.current_cell = []
        elif tag in {"br", "p", "div", "li"} and self.current_cell is not None:
            self.current_cell.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if not self.capturing:
            return
        if tag == "td" and self.current_cell is not None:
            if self.current_row is not None:
                self.current_row.append("".join(self.current_cell))
            self.current_cell = None
        elif tag == "tr" and self.current_row is not None:
            self.rows.append(self.current_row)
            self.current_row = None
        elif tag == "table":
            self.table_depth -= 1
            if self.table_depth == 0:
                self.capturing = False
                self.done = True

    def handle_data(self, data: str) -> None:
        if self.capturing and self.current_cell is not None:
            self.current_cell.append(data)


class GloryPressClient:
    def __init__(self, timeout: float, delay: float, retries: int) -> None:
        self.timeout = timeout
        self.delay = delay
        self.retries = retries
        self.connection: http.client.HTTPSConnection | None = None
        self.context = ssl.create_default_context()

    def close(self) -> None:
        if self.connection is not None:
            self.connection.close()
            self.connection = None

    def _connect(self) -> http.client.HTTPSConnection:
        if self.connection is None:
            self.connection = http.client.HTTPSConnection(
                HOST,
                timeout=self.timeout,
                context=self.context,
            )
        return self.connection

    def get(self, path: str) -> bytes:
        last_error: Exception | None = None
        for attempt in range(self.retries + 1):
            started = time.monotonic()
            try:
                connection = self._connect()
                connection.request(
                    "GET",
                    path,
                    headers={
                        "Accept": "text/html,application/xhtml+xml",
                        "Accept-Encoding": "identity",
                        "Connection": "keep-alive",
                        "User-Agent": USER_AGENT,
                    },
                )
                response = connection.getresponse()
                payload = response.read()
                if response.status != 200:
                    raise RuntimeError(f"HTTP {response.status} {response.reason}")
                return payload
            except Exception as error:  # noqa: BLE001 - report network failures with context
                last_error = error
                self.close()
                if attempt >= self.retries:
                    break
                time.sleep(min(2 ** attempt, 5))
            finally:
                elapsed = time.monotonic() - started
                if elapsed < self.delay:
                    time.sleep(self.delay - elapsed)
        raise RuntimeError(f"request failed after {self.retries + 1} attempts: {path}: {last_error}")


def normalize_cell(value: str) -> str:
    value = value.replace("\r", "").replace("\xa0", " ")
    lines = []
    for raw_line in value.split("\n"):
        line = re.sub(r"[ \t]+", " ", raw_line).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def extract_rows(html: str, anchor_name: str, navigation_markers: list[str]) -> list[str]:
    parser = AnchoredTableParser(anchor_name)
    parser.feed(html)
    rows = []
    for cells in parser.rows:
        normalized = " ".join(filter(None, (normalize_cell(cell) for cell in cells))).strip()
        words = normalized.split()
        is_navigation = bool(words) and all(word in navigation_markers for word in words)
        if normalized and not is_navigation:
            rows.append(normalized)
    return rows


def parse_entry(raw: bytes, book: Book, month: int, day: int) -> dict[str, str]:
    # The page declares Big5 but mixes CP950 and Big5-HKSCS characters. The
    # HKSCS codec covers both sets; bid=1 also has one malformed byte in the
    # legacy navigation markup, so decode with replacement and reject any
    # replacement characters that make it into the extracted body.
    html = raw.decode("big5hkscs", errors="replace")
    requested_date = f"{month}/{day}"
    displayed_dates = re.findall(
        r'<td\s+align=["\']center["\']>\s*(\d{1,2}/\d{1,2})\s*</td>',
        html,
        flags=re.IGNORECASE,
    )
    if requested_date not in displayed_dates:
        raise ValueError(f"response date mismatch for bid={book.book_id}: requested {requested_date}, got {displayed_dates}")
    if RIGHTS_NOTICE not in html:
        raise ValueError(f"rights notice missing for bid={book.book_id} date={requested_date}")

    rows = extract_rows(html, "#CN", ["上一篇", "下一篇"])

    if len(rows) < 4:
        raise ValueError(f"Chinese content table is incomplete for bid={book.book_id} date={requested_date}: {rows}")
    book_heading, title, verse, *body_rows = rows
    if not book_heading.startswith(book.name.replace("（日）", "(日)").replace("（夜）", "(夜)")):
        expected_prefix = {
            1: "荒漠甘泉",
            2: "慕安德烈每日靈修",
            3: "信心的支票簿",
            4: "司布真每日靈修(日)",
            5: "司布真每日靈修(夜)",
        }[book.book_id]
        if not book_heading.startswith(expected_prefix):
            raise ValueError(f"book heading mismatch for bid={book.book_id}: {book_heading}")

    verse = re.sub(r"^經文\s*[:：]\s*", "", verse).strip()
    body = "\n\n".join(body_rows).strip()
    content = "\n\n".join(part for part in [title, verse, body] if part).strip()
    for marker in ["�", "<script", "<table"]:
        if marker in content:
            raise ValueError(f"unexpected marker {marker!r} in bid={book.book_id} date={requested_date}")
    if re.search(r"(^|\n)\s*(上一篇|下一篇)\s*(\n|$)", content):
        raise ValueError(f"unexpected navigation line in bid={book.book_id} date={requested_date}")
    if not title or not verse or not body or len(content) < 80:
        raise ValueError(f"content is unexpectedly short for bid={book.book_id} date={requested_date}")

    english_rows = extract_rows(html, "#EN", ["Privious", "Previous", "Next"])
    if english_rows and re.match(r"^Scripture\s*:", english_rows[0], flags=re.IGNORECASE):
        repaired_title = ENGLISH_TITLE_REPAIRS.get((book.book_id, month, day), "")
        if repaired_title:
            english_rows.insert(0, repaired_title)
    if len(english_rows) < 3:
        raise ValueError(
            f"English content table is incomplete for bid={book.book_id} date={requested_date}: {english_rows}"
        )
    title_en, verse_en, *body_rows_en = english_rows
    verse_en = re.sub(r"^Scripture\s*:\s*", "", verse_en, flags=re.IGNORECASE).strip()
    body_en = "\n\n".join(body_rows_en).strip()
    content_en = "\n\n".join(part for part in [title_en, verse_en, body_en] if part).strip()
    for marker in ["�", "<script", "<table"]:
        if marker in content_en:
            raise ValueError(
                f"unexpected English marker {marker!r} in bid={book.book_id} date={requested_date}"
            )
    if not title_en or not verse_en or not body_en or len(content_en) < 80:
        raise ValueError(f"English content is unexpectedly short for bid={book.book_id} date={requested_date}")

    return {
        "title": title,
        "verse": verse,
        "content": content,
        "title_en": title_en,
        "verse_en": verse_en,
        "content_en": content_en,
    }


def all_dates() -> list[tuple[int, int]]:
    return [
        (month, day)
        for month in range(1, 13)
        for day in range(1, calendar.monthrange(CALENDAR_YEAR, month)[1] + 1)
    ]


def source_path(book_id: int, month: int, day: int) -> str:
    query = urlencode({"bid": book_id, "rdate": f"{month}/{day}"})
    return f"{SOURCE_PATH}?{query}"


def fetch_book(
    client: GloryPressClient,
    book: Book,
    dates: list[tuple[int, int]],
    cache_dir: Path,
    refresh: bool,
) -> tuple[list[dict], list[dict]]:
    entries = []
    failures = []
    for index, (month, day) in enumerate(dates, start=1):
        cache_path = cache_dir / f"bid{book.book_id}-{month:02d}-{day:02d}.html"
        try:
            if cache_path.exists() and not refresh:
                raw = cache_path.read_bytes()
            else:
                raw = client.get(source_path(book.book_id, month, day))
                cache_path.write_bytes(raw)
            parsed = parse_entry(raw, book, month, day)
            entries.append({"month": month, "day": day, **parsed})
            if index == 1 or index % 25 == 0 or index == len(dates):
                print(f"[{book.key}] {index}/{len(dates)} fetched", flush=True)
        except Exception as error:  # noqa: BLE001 - collect all failed dates in the report
            failures.append({"month": month, "day": day, "error": str(error)})
            print(f"[{book.key}] failed {month}/{day}: {error}", file=sys.stderr, flush=True)
    return entries, failures


def build_payload(book: Book, entries: list[dict], generated_at: str, sample: bool) -> dict:
    data = []
    for entry in entries:
        month = entry["month"]
        day = entry["day"]
        data.append({
            "id": f"{month}-{day}",
            "date": f"{CALENDAR_YEAR}-{month:02d}-{day:02d}",
            "year": CALENDAR_YEAR,
            "month": month,
            "day": day,
            "title": entry["title"],
            "verse": entry["verse"],
            "content": entry["content"],
            "title_en": entry["title_en"],
            "verse_en": entry["verse_en"],
            "content_en": entry["content_en"],
            "source": book.name,
            "author": book.author,
            "created_at": generated_at,
            "updated_at": generated_at,
        })
    payload = {
        "data": data,
        "total_count": len(data),
        "book": book.name,
        "author": book.author,
        "book_key": book.key,
        "calendar_year": CALENDAR_YEAR,
        "source_book_id": book.book_id,
        "source_url": f"{INDEX_URL}?bid={book.book_id}",
        "source_index_url": INDEX_URL,
        "source_encoding": "Big5-HKSCS (Big5/CP950-compatible)",
        "source_languages": ["zh-Hant", "en"],
        "rights_notice": RIGHTS_NOTICE,
        "robots_url": ROBOTS_URL,
        "sample": sample,
        "generated_at": generated_at,
    }
    repaired_titles = [
        {
            "date": f"{CALENDAR_YEAR}-{month:02d}-{day:02d}",
            "field": "title_en",
            "value": title,
            "reason": "GloryPress source field is blank",
            "verification_source": ENGLISH_TITLE_REPAIR_SOURCE,
        }
        for (book_id, month, day), title in ENGLISH_TITLE_REPAIRS.items()
        if book_id == book.book_id and any(
            item["month"] == month and item["day"] == day for item in entries
        )
    ]
    if repaired_titles:
        payload["source_repairs"] = repaired_titles
    return payload


def validate_payload(payload: dict, expected_dates: list[tuple[int, int]], sample: bool) -> None:
    data = payload["data"]
    identities = [item["id"] for item in data]
    dates = [item["date"] for item in data]
    expected_ids = {f"{month}-{day}" for month, day in expected_dates}
    if payload["total_count"] != len(data):
        raise ValueError("total_count does not match data length")
    if len(set(identities)) != len(identities) or len(set(dates)) != len(dates):
        raise ValueError("duplicate id or date detected")
    if set(identities) != expected_ids:
        raise ValueError(f"date coverage mismatch: expected={sorted(expected_ids)} actual={sorted(identities)}")
    if not sample and len(data) != 366:
        raise ValueError(f"full calendar must contain 366 entries, got {len(data)}")
    if any(not item["content"].strip() for item in data):
        raise ValueError("empty content detected")
    if any(not item["content_en"].strip() for item in data):
        raise ValueError("empty English content detected")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    books = parser.add_mutually_exclusive_group(required=True)
    books.add_argument("--book-id", type=int, choices=BOOKS, action="append")
    books.add_argument("--all", action="store_true")
    parser.add_argument("--sample", action="store_true", help="fetch only 1/1, 2/29 and 12/31")
    parser.add_argument("--output-dir", type=Path, default=Path("/tmp/glorypress-devotionals"))
    parser.add_argument("--cache-dir", type=Path, default=Path("/tmp/glorypress-cache"))
    parser.add_argument("--delay", type=float, default=0.5, help="minimum seconds between network requests")
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument("--refresh", action="store_true", help="ignore cached HTML")
    args = parser.parse_args()
    if args.delay < 0.25:
        parser.error("--delay must be at least 0.25 seconds")
    if args.retries < 0:
        parser.error("--retries must be non-negative")
    return args


def main() -> int:
    args = parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    selected_ids = sorted(BOOKS) if args.all else sorted(set(args.book_id))
    dates = [(1, 1), (2, 29), (12, 31)] if args.sample else all_dates()
    generated_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    client = GloryPressClient(args.timeout, args.delay, args.retries)
    try:
        for book_id in selected_ids:
            book = BOOKS[book_id]
            entries, failures = fetch_book(client, book, dates, args.cache_dir, args.refresh)
            report = {
                "book_id": book_id,
                "book_key": book.key,
                "requested": len(dates),
                "succeeded": len(entries),
                "failed": len(failures),
                "failures": failures,
                "generated_at": generated_at,
            }
            report_path = args.output_dir / f"{book.key}-fetch-report.json"
            report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            if failures:
                print(f"[{book.key}] incomplete; report: {report_path}", file=sys.stderr)
                return 1
            payload = build_payload(book, entries, generated_at, args.sample)
            validate_payload(payload, dates, args.sample)
            suffix = "-sample" if args.sample else ""
            output_path = args.output_dir / book.file_name.replace("-calendar.json", f"{suffix}-calendar.json")
            output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            digest = hashlib.sha256(output_path.read_bytes()).hexdigest()
            print(f"[{book.key}] wrote {output_path} ({len(entries)} entries, sha256={digest})")
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

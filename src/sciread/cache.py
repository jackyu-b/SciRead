"""SQLite local translation cache (WAL mode, indexed by doc/page/mode/model/prompt)."""

from __future__ import annotations

import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from sciread.paths import get_cache_db_path


@dataclass
class CacheEntry:
    doc_hash: str
    page_index: int
    mode: str
    model_key: str
    prompt_hash: str
    model_name: str
    markdown_text: str
    source_chars: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    elapsed_ms: int = 0
    created_at: float = 0.0
    updated_at: float = 0.0


class TranslationCache:
    """Thread-safe SQLite translation cache."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or get_cache_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(
            str(self.db_path),
            check_same_thread=False,
            timeout=15.0,
        )
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS translations (
                    doc_hash TEXT NOT NULL,
                    page_index INTEGER NOT NULL,
                    mode TEXT NOT NULL,
                    model_key TEXT NOT NULL,
                    prompt_hash TEXT NOT NULL,
                    model_name TEXT NOT NULL DEFAULT '',
                    markdown_text TEXT NOT NULL,
                    source_chars INTEGER NOT NULL DEFAULT 0,
                    prompt_tokens INTEGER NOT NULL DEFAULT 0,
                    completion_tokens INTEGER NOT NULL DEFAULT 0,
                    elapsed_ms INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    PRIMARY KEY (doc_hash, page_index, mode, model_key, prompt_hash)
                );
                """
            )
            self._conn.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_translations_doc_page
                ON translations (doc_hash, page_index);
                """
            )
            self._conn.commit()

    def get(
        self,
        doc_hash: str,
        page_index: int,
        mode: str,
        model_key: str,
        prompt_hash: str,
    ) -> CacheEntry | None:
        if not doc_hash:
            return None
        with self._lock:
            row = self._conn.execute(
                """
                SELECT * FROM translations
                WHERE doc_hash=? AND page_index=? AND mode=? AND model_key=? AND prompt_hash=?
                """,
                (doc_hash, page_index, mode, model_key, prompt_hash),
            ).fetchone()
        if not row:
            return None
        return CacheEntry(
            doc_hash=row["doc_hash"],
            page_index=row["page_index"],
            mode=row["mode"],
            model_key=row["model_key"],
            prompt_hash=row["prompt_hash"],
            model_name=row["model_name"],
            markdown_text=row["markdown_text"],
            source_chars=row["source_chars"],
            prompt_tokens=row["prompt_tokens"],
            completion_tokens=row["completion_tokens"],
            elapsed_ms=row["elapsed_ms"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def get_any_for_page(
        self,
        doc_hash: str,
        page_index: int,
        mode: str | None = None,
    ) -> CacheEntry | None:
        """Return the most recent cached translation for a page (e.g. offline fallback)."""
        if not doc_hash:
            return None
        with self._lock:
            if mode:
                row = self._conn.execute(
                    """
                    SELECT * FROM translations
                    WHERE doc_hash=? AND page_index=? AND mode=?
                    ORDER BY updated_at DESC LIMIT 1
                    """,
                    (doc_hash, page_index, mode),
                ).fetchone()
            else:
                row = self._conn.execute(
                    """
                    SELECT * FROM translations
                    WHERE doc_hash=? AND page_index=?
                    ORDER BY updated_at DESC LIMIT 1
                    """,
                    (doc_hash, page_index),
                ).fetchone()
        if not row:
            return None
        return CacheEntry(
            doc_hash=row["doc_hash"],
            page_index=row["page_index"],
            mode=row["mode"],
            model_key=row["model_key"],
            prompt_hash=row["prompt_hash"],
            model_name=row["model_name"],
            markdown_text=row["markdown_text"],
            source_chars=row["source_chars"],
            prompt_tokens=row["prompt_tokens"],
            completion_tokens=row["completion_tokens"],
            elapsed_ms=row["elapsed_ms"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def put(self, entry: CacheEntry) -> None:
        if not entry.doc_hash or not entry.markdown_text.strip():
            return
        now = time.time()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO translations (
                    doc_hash, page_index, mode, model_key, prompt_hash,
                    model_name, markdown_text, source_chars,
                    prompt_tokens, completion_tokens, elapsed_ms,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(doc_hash, page_index, mode, model_key, prompt_hash)
                DO UPDATE SET
                    model_name=excluded.model_name,
                    markdown_text=excluded.markdown_text,
                    source_chars=excluded.source_chars,
                    prompt_tokens=excluded.prompt_tokens,
                    completion_tokens=excluded.completion_tokens,
                    elapsed_ms=excluded.elapsed_ms,
                    updated_at=excluded.updated_at
                """,
                (
                    entry.doc_hash,
                    entry.page_index,
                    entry.mode,
                    entry.model_key,
                    entry.prompt_hash,
                    entry.model_name,
                    entry.markdown_text,
                    entry.source_chars,
                    entry.prompt_tokens,
                    entry.completion_tokens,
                    entry.elapsed_ms,
                    now,
                    now,
                ),
            )
            self._conn.commit()

    def delete_document(self, doc_hash: str) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM translations WHERE doc_hash=?", (doc_hash,))
            self._conn.commit()
            return cur.rowcount

    def clear_all(self) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM translations")
            self._conn.commit()
            return cur.rowcount

    def stats(self) -> dict[str, int]:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT
                    COUNT(*) AS entries,
                    COUNT(DISTINCT doc_hash) AS docs,
                    COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
                    COALESCE(SUM(completion_tokens), 0) AS completion_tokens
                FROM translations
                """
            ).fetchone()
        size_bytes = self.db_path.stat().st_size if self.db_path.exists() else 0
        return {
            "entries": int(row["entries"]),
            "docs": int(row["docs"]),
            "prompt_tokens": int(row["prompt_tokens"]),
            "completion_tokens": int(row["completion_tokens"]),
            "size_bytes": int(size_bytes),
        }

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except Exception:
                pass

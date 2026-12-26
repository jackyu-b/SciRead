use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheEntry {
    pub doc_hash: String,
    pub page_index: usize,
    pub mode: String,
    pub model_key: String,
    pub prompt_hash: String,
    pub model_name: String,
    pub markdown_text: String,
    #[serde(default)]
    pub source_chars: usize,
    #[serde(default)]
    pub prompt_tokens: u64,
    #[serde(default)]
    pub completion_tokens: u64,
    #[serde(default)]
    pub elapsed_ms: u64,
    #[serde(default)]
    pub created_at: f64,
    #[serde(default)]
    pub updated_at: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageLayoutCacheEntry {
    pub doc_hash: String,
    pub page_index: usize,
    pub detector_key: String,
    pub boxes_json: String,
    pub structured_text: String,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub infer_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheStats {
    pub entries: u64,
    pub docs: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub size_bytes: u64,
    #[serde(default)]
    pub snippet_entries: u64,
    #[serde(default)]
    pub layout_entries: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnippetCacheEntry {
    pub cache_key: String,
    pub kind: String,
    pub action: String,
    pub doc_hash: String,
    pub page_index: usize,
    pub engine_key: String,
    pub model_name: String,
    pub markdown_text: String,
    #[serde(default)]
    pub prompt_tokens: u64,
    #[serde(default)]
    pub completion_tokens: u64,
    #[serde(default)]
    pub elapsed_ms: u64,
}

pub struct TranslationCache {
    db_path: PathBuf,
    conn: Mutex<Connection>,
}

fn now_epoch_f64() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

impl TranslationCache {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建缓存目录失败: {e}"))?;
        }
        let conn = Connection::open(&db_path).map_err(|e| format!("打开 SQLite 缓存失败: {e}"))?;
        conn.execute_batch(
            r#"
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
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
            CREATE INDEX IF NOT EXISTS idx_translations_doc_page
            ON translations (doc_hash, page_index);
            CREATE TABLE IF NOT EXISTS snippets (
                cache_key TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                action TEXT NOT NULL,
                doc_hash TEXT NOT NULL DEFAULT '',
                page_index INTEGER NOT NULL DEFAULT 0,
                engine_key TEXT NOT NULL,
                model_name TEXT NOT NULL DEFAULT '',
                markdown_text TEXT NOT NULL,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                elapsed_ms INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_snippets_doc
            ON snippets (doc_hash);
            CREATE TABLE IF NOT EXISTS page_layouts (
                doc_hash TEXT NOT NULL,
                page_index INTEGER NOT NULL,
                detector_key TEXT NOT NULL,
                boxes_json TEXT NOT NULL,
                structured_text TEXT NOT NULL,
                width REAL NOT NULL DEFAULT 0,
                height REAL NOT NULL DEFAULT 0,
                infer_ms INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                PRIMARY KEY (doc_hash, page_index, detector_key)
            );
            "#,
        )
        .map_err(|e| format!("初始化缓存表失败: {e}"))?;
        Ok(Self {
            db_path,
            conn: Mutex::new(conn),
        })
    }

    pub fn get(
        &self,
        doc_hash: &str,
        page_index: usize,
        mode: &str,
        model_key: &str,
        prompt_hash: &str,
    ) -> Option<CacheEntry> {
        if doc_hash.is_empty() {
            return None;
        }
        let conn = self.conn.lock();
        conn.query_row(
            r#"
            SELECT doc_hash, page_index, mode, model_key, prompt_hash,
                   model_name, markdown_text, source_chars,
                   prompt_tokens, completion_tokens, elapsed_ms,
                   created_at, updated_at
            FROM translations
            WHERE doc_hash=?1 AND page_index=?2 AND mode=?3 AND model_key=?4 AND prompt_hash=?5
            "#,
            params![doc_hash, page_index as i64, mode, model_key, prompt_hash],
            |row| {
                Ok(CacheEntry {
                    doc_hash: row.get(0)?,
                    page_index: row.get::<_, i64>(1)? as usize,
                    mode: row.get(2)?,
                    model_key: row.get(3)?,
                    prompt_hash: row.get(4)?,
                    model_name: row.get(5)?,
                    markdown_text: row.get(6)?,
                    source_chars: row.get::<_, i64>(7)? as usize,
                    prompt_tokens: row.get::<_, i64>(8)? as u64,
                    completion_tokens: row.get::<_, i64>(9)? as u64,
                    elapsed_ms: row.get::<_, i64>(10)? as u64,
                    created_at: row.get(11)?,
                    updated_at: row.get(12)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn get_any_for_page(
        &self,
        doc_hash: &str,
        page_index: usize,
        mode: Option<&str>,
    ) -> Option<CacheEntry> {
        if doc_hash.is_empty() {
            return None;
        }
        let conn = self.conn.lock();
        let row_mapper = |row: &rusqlite::Row<'_>| -> rusqlite::Result<CacheEntry> {
            Ok(CacheEntry {
                doc_hash: row.get(0)?,
                page_index: row.get::<_, i64>(1)? as usize,
                mode: row.get(2)?,
                model_key: row.get(3)?,
                prompt_hash: row.get(4)?,
                model_name: row.get(5)?,
                markdown_text: row.get(6)?,
                source_chars: row.get::<_, i64>(7)? as usize,
                prompt_tokens: row.get::<_, i64>(8)? as u64,
                completion_tokens: row.get::<_, i64>(9)? as u64,
                elapsed_ms: row.get::<_, i64>(10)? as u64,
                created_at: row.get(11)?,
                updated_at: row.get(12)?,
            })
        };

        if let Some(m) = mode {
            conn.query_row(
                r#"
                SELECT doc_hash, page_index, mode, model_key, prompt_hash,
                       model_name, markdown_text, source_chars,
                       prompt_tokens, completion_tokens, elapsed_ms,
                       created_at, updated_at
                FROM translations
                WHERE doc_hash=?1 AND page_index=?2 AND mode=?3
                ORDER BY updated_at DESC LIMIT 1
                "#,
                params![doc_hash, page_index as i64, m],
                row_mapper,
            )
            .optional()
            .ok()
            .flatten()
        } else {
            conn.query_row(
                r#"
                SELECT doc_hash, page_index, mode, model_key, prompt_hash,
                       model_name, markdown_text, source_chars,
                       prompt_tokens, completion_tokens, elapsed_ms,
                       created_at, updated_at
                FROM translations
                WHERE doc_hash=?1 AND page_index=?2
                ORDER BY updated_at DESC LIMIT 1
                "#,
                params![doc_hash, page_index as i64],
                row_mapper,
            )
            .optional()
            .ok()
            .flatten()
        }
    }

    pub fn list_cached_pages(&self, doc_hash: &str) -> Vec<usize> {
        if doc_hash.is_empty() {
            return Vec::new();
        }
        let conn = self.conn.lock();
        let mut stmt = match conn.prepare(
            "SELECT DISTINCT page_index FROM translations WHERE doc_hash=?1 ORDER BY page_index ASC",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        stmt.query_map(params![doc_hash], |row| Ok(row.get::<_, i64>(0)? as usize))
            .map(|iter| iter.flatten().collect())
            .unwrap_or_default()
    }

    pub fn put(&self, entry: &CacheEntry) -> Result<(), String> {
        if entry.doc_hash.is_empty() || entry.markdown_text.trim().is_empty() {
            return Ok(());
        }
        let now = now_epoch_f64();
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO translations (
                doc_hash, page_index, mode, model_key, prompt_hash,
                model_name, markdown_text, source_chars,
                prompt_tokens, completion_tokens, elapsed_ms,
                created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ON CONFLICT(doc_hash, page_index, mode, model_key, prompt_hash)
            DO UPDATE SET
                model_name=excluded.model_name,
                markdown_text=excluded.markdown_text,
                source_chars=excluded.source_chars,
                prompt_tokens=excluded.prompt_tokens,
                completion_tokens=excluded.completion_tokens,
                elapsed_ms=excluded.elapsed_ms,
                updated_at=excluded.updated_at
            "#,
            params![
                entry.doc_hash,
                entry.page_index as i64,
                entry.mode,
                entry.model_key,
                entry.prompt_hash,
                entry.model_name,
                entry.markdown_text,
                entry.source_chars as i64,
                entry.prompt_tokens as i64,
                entry.completion_tokens as i64,
                entry.elapsed_ms as i64,
                now,
                now,
            ],
        )
        .map_err(|e| format!("写入缓存失败: {e}"))?;
        Ok(())
    }

    pub fn get_snippet(&self, cache_key: &str) -> Option<SnippetCacheEntry> {
        if cache_key.is_empty() {
            return None;
        }
        let conn = self.conn.lock();
        conn.query_row(
            r#"
            SELECT cache_key, kind, action, doc_hash, page_index, engine_key,
                   model_name, markdown_text, prompt_tokens, completion_tokens, elapsed_ms
            FROM snippets WHERE cache_key=?1
            "#,
            params![cache_key],
            |row| {
                Ok(SnippetCacheEntry {
                    cache_key: row.get(0)?,
                    kind: row.get(1)?,
                    action: row.get(2)?,
                    doc_hash: row.get(3)?,
                    page_index: row.get::<_, i64>(4)? as usize,
                    engine_key: row.get(5)?,
                    model_name: row.get(6)?,
                    markdown_text: row.get(7)?,
                    prompt_tokens: row.get::<_, i64>(8)? as u64,
                    completion_tokens: row.get::<_, i64>(9)? as u64,
                    elapsed_ms: row.get::<_, i64>(10)? as u64,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn put_snippet(&self, entry: &SnippetCacheEntry) -> Result<(), String> {
        if entry.cache_key.is_empty() || entry.markdown_text.trim().is_empty() {
            return Ok(());
        }
        let now = now_epoch_f64();
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO snippets (
                cache_key, kind, action, doc_hash, page_index, engine_key,
                model_name, markdown_text, prompt_tokens, completion_tokens, elapsed_ms,
                created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ON CONFLICT(cache_key)
            DO UPDATE SET
                model_name=excluded.model_name,
                markdown_text=excluded.markdown_text,
                prompt_tokens=excluded.prompt_tokens,
                completion_tokens=excluded.completion_tokens,
                elapsed_ms=excluded.elapsed_ms,
                updated_at=excluded.updated_at
            "#,
            params![
                entry.cache_key,
                entry.kind,
                entry.action,
                entry.doc_hash,
                entry.page_index as i64,
                entry.engine_key,
                entry.model_name,
                entry.markdown_text,
                entry.prompt_tokens as i64,
                entry.completion_tokens as i64,
                entry.elapsed_ms as i64,
                now,
                now,
            ],
        )
        .map_err(|e| format!("写入局部缓存失败: {e}"))?;
        Ok(())
    }

    pub fn get_page_layout(
        &self,
        doc_hash: &str,
        page_index: usize,
        detector_key: &str,
    ) -> Option<PageLayoutCacheEntry> {
        if doc_hash.is_empty() {
            return None;
        }
        let conn = self.conn.lock();
        conn.query_row(
            r#"
            SELECT doc_hash, page_index, detector_key, boxes_json, structured_text,
                   width, height, infer_ms
            FROM page_layouts
            WHERE doc_hash=?1 AND page_index=?2 AND detector_key=?3
            "#,
            params![doc_hash, page_index as i64, detector_key],
            |row| {
                Ok(PageLayoutCacheEntry {
                    doc_hash: row.get(0)?,
                    page_index: row.get::<_, i64>(1)? as usize,
                    detector_key: row.get(2)?,
                    boxes_json: row.get(3)?,
                    structured_text: row.get(4)?,
                    width: row.get(5)?,
                    height: row.get(6)?,
                    infer_ms: row.get::<_, i64>(7)? as u64,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn put_page_layout(&self, entry: &PageLayoutCacheEntry) -> Result<(), String> {
        if entry.doc_hash.is_empty() {
            return Ok(());
        }
        let now = now_epoch_f64();
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO page_layouts (
                doc_hash, page_index, detector_key, boxes_json, structured_text,
                width, height, infer_ms, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(doc_hash, page_index, detector_key)
            DO UPDATE SET
                boxes_json=excluded.boxes_json,
                structured_text=excluded.structured_text,
                width=excluded.width,
                height=excluded.height,
                infer_ms=excluded.infer_ms,
                created_at=excluded.created_at
            "#,
            params![
                entry.doc_hash,
                entry.page_index as i64,
                entry.detector_key,
                entry.boxes_json,
                entry.structured_text,
                entry.width,
                entry.height,
                entry.infer_ms as i64,
                now,
            ],
        )
        .map_err(|e| format!("写入版面缓存失败: {e}"))?;
        Ok(())
    }

    pub fn clear_layouts(&self) -> Result<usize, String> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM page_layouts", [])
            .map_err(|e| format!("清空版面缓存失败: {e}"))
    }

    pub fn clear_snippets(&self) -> Result<usize, String> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM snippets", [])
            .map_err(|e| format!("清空局部缓存失败: {e}"))
    }

    pub fn delete_document(&self, doc_hash: &str) -> Result<usize, String> {
        let conn = self.conn.lock();
        let n = conn
            .execute("DELETE FROM translations WHERE doc_hash=?1", params![doc_hash])
            .map_err(|e| format!("清除文档缓存失败: {e}"))?;
        let _ = conn.execute("DELETE FROM snippets WHERE doc_hash=?1", params![doc_hash]);
        let _ = conn.execute("DELETE FROM page_layouts WHERE doc_hash=?1", params![doc_hash]);
        Ok(n)
    }

    pub fn clear_all(&self) -> Result<usize, String> {
        let conn = self.conn.lock();
        let n = conn
            .execute("DELETE FROM translations", [])
            .map_err(|e| format!("清空缓存失败: {e}"))?;
        let _ = conn.execute("DELETE FROM snippets", []);
        let _ = conn.execute("DELETE FROM page_layouts", []);
        Ok(n)
    }

    pub fn stats(&self) -> CacheStats {
        let conn = self.conn.lock();
        let (entries, docs, prompt_tokens, completion_tokens) = conn
            .query_row(
                r#"
                SELECT
                    COUNT(*),
                    COUNT(DISTINCT doc_hash),
                    COALESCE(SUM(prompt_tokens), 0),
                    COALESCE(SUM(completion_tokens), 0)
                FROM translations
                "#,
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)? as u64,
                        row.get::<_, i64>(1)? as u64,
                        row.get::<_, i64>(2)? as u64,
                        row.get::<_, i64>(3)? as u64,
                    ))
                },
            )
            .unwrap_or((0, 0, 0, 0));
        let snippet_entries = conn
            .query_row("SELECT COUNT(*) FROM snippets", [], |row| {
                Ok(row.get::<_, i64>(0)? as u64)
            })
            .unwrap_or(0);
        let layout_entries = conn
            .query_row("SELECT COUNT(*) FROM page_layouts", [], |row| {
                Ok(row.get::<_, i64>(0)? as u64)
            })
            .unwrap_or(0);
        let size_bytes = fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0);
        CacheStats {
            entries,
            docs,
            prompt_tokens,
            completion_tokens,
            size_bytes,
            snippet_entries,
            layout_entries,
        }
    }
}

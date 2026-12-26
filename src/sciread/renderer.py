"""Markdown + LaTeX math protection and offline KaTeX HTML builder."""

from __future__ import annotations

import html
import json
import re
from pathlib import Path
from typing import Literal

import markdown

from sciread.paths import get_katex_dir

MathKind = Literal["display", "inline"]

# Protected LaTeX environment names that may appear standalone without $$...$$
_MATH_ENV_NAMES = (
    "equation",
    "equation\\*",
    "align",
    "align\\*",
    "gather",
    "gather\\*",
    "multline",
    "multline\\*",
    "eqnarray",
    "eqnarray\\*",
    "flalign",
    "flalign\\*",
    "alignat",
    "alignat\\*",
    "cases",
    "matrix",
    "pmatrix",
    "bmatrix",
    "vmatrix",
    "Vmatrix",
    "array",
)
_ENV_ALT = "|".join(_MATH_ENV_NAMES)

_FENCE_RE = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~)")
_INLINE_CODE_RE = re.compile(r"(`[^`\n]+`)")

_DISPLAY_DOLLAR_RE = re.compile(r"\$\$([\s\S]+?)\$\$")
_DISPLAY_BRACKET_RE = re.compile(r"\\\[([\s\S]+?)\\\]")
_DISPLAY_ENV_RE = re.compile(rf"(\\begin{{({_ENV_ALT})}}[\s\S]*?\\end{{\2}})")
_INLINE_PAREN_RE = re.compile(r"\\\(([\s\S]+?)\\\)")
# Inline $...$ : disallow leading/trailing space right inside $, disallow escaped \$, disallow newline
_INLINE_DOLLAR_RE = re.compile(r"(?<!\\)(?<!\$)\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)(?<!\\)\$(?!\$)")

# Highlight uncertainty markers produced by our STEM prompt
_UNCERTAIN_MARKER_RE = re.compile(r"(\[(?:无法可靠识别|公式待核对)[^\]]*\])")

_TOKEN_PREFIX = "\x00SCIREADMATH"
_CODE_PREFIX = "\x00SCIREADCODE"
_TOKEN_RE = re.compile(r"\x00SCIREADMATH(\d+)\x00")
_CODE_RESTORE_RE = re.compile(r"\x00SCIREADCODE(\d+)\x00")


def _sanitize_math_tex(tex: str) -> str:
    """Minor normalization so KaTeX renders common LLM LaTeX cleanly."""
    cleaned = tex.strip()
    # Map unsupported eqnarray lightly if needed? KaTeX supports align/aligned nicely.
    cleaned = re.sub(r"\\begin\{eqnarray\*?\}", r"\\begin{aligned}", cleaned)
    cleaned = re.sub(r"\\end\{eqnarray\*?\}", r"\\end{aligned}", cleaned)
    return cleaned


def markdown_to_html_fragment(md_text: str) -> str:
    """Convert Markdown with embedded LaTeX math into HTML safe for KaTeX rendering."""
    if not md_text or not md_text.strip():
        return ""

    # Normalize line endings
    text = md_text.replace("\r\n", "\n").replace("\r", "\n")

    code_store: list[str] = []
    math_store: list[tuple[MathKind, str]] = []

    def _save_code(match: re.Match[str]) -> str:
        idx = len(code_store)
        code_store.append(match.group(0))
        return f"{_CODE_PREFIX}{idx}\x00"

    def _save_math(kind: MathKind, tex: str) -> str:
        idx = len(math_store)
        math_store.append((kind, _sanitize_math_tex(tex)))
        if kind == "display":
            return f"\n\n{_TOKEN_PREFIX}{idx}\x00\n\n"
        return f"{_TOKEN_PREFIX}{idx}\x00"

    # 1. Protect fenced code blocks & inline code so `$` inside code is untouched
    text = _FENCE_RE.sub(_save_code, text)
    text = _INLINE_CODE_RE.sub(_save_code, text)

    # 2. Protect display math first
    text = _DISPLAY_DOLLAR_RE.sub(lambda m: _save_math("display", m.group(1)), text)
    text = _DISPLAY_BRACKET_RE.sub(lambda m: _save_math("display", m.group(1)), text)
    text = _DISPLAY_ENV_RE.sub(lambda m: _save_math("display", m.group(1)), text)

    # 3. Protect inline math
    text = _INLINE_PAREN_RE.sub(lambda m: _save_math("inline", m.group(1)), text)
    text = _INLINE_DOLLAR_RE.sub(lambda m: _save_math("inline", m.group(1)), text)

    # 4. Restore code blocks so Python-Markdown parses them properly (math placeholders stay safe!)
    def _restore_code(match: re.Match[str]) -> str:
        return code_store[int(match.group(1))]

    text = _CODE_RESTORE_RE.sub(_restore_code, text)

    # 5. Parse Markdown
    md = markdown.Markdown(
        extensions=[
            "tables",
            "fenced_code",
            "sane_lists",
        ]
    )
    rendered = md.convert(text)

    # 6. Highlight uncertainty markers outside tags
    def _highlight_uncertain(html_fragment: str) -> str:
        parts = re.split(r"(<[^>]+>)", html_fragment)
        for i in range(0, len(parts), 2):
            parts[i] = _UNCERTAIN_MARKER_RE.sub(
                r'<span class="uncertain-badge">\1</span>', parts[i]
            )
        return "".join(parts)

    rendered = _highlight_uncertain(rendered)

    # 7. Restore math placeholders as data-tex nodes (KaTeX renders them in JS)
    def _restore_math(match: re.Match[str]) -> str:
        idx = int(match.group(1))
        kind, tex = math_store[idx]
        escaped = html.escape(tex, quote=True)
        if kind == "display":
            return f'<div class="math-display" data-display="1" data-tex="{escaped}">{escaped}</div>'
        return f'<span class="math-inline" data-display="0" data-tex="{escaped}">{escaped}</span>'

    rendered = _TOKEN_RE.sub(_restore_math, rendered)
    # Unwrap <p><div class="math-display">...</div></p> for valid DOM
    rendered = re.sub(
        r"<p>\s*(<div class=\"math-display\"[^>]*>[\s\S]*?</div>)\s*</p>",
        r"\1",
        rendered,
    )
    return rendered


def build_reader_shell_html(
    *,
    theme: str = "light",
    font_size: int = 15,
    katex_dir: Path | None = None,
) -> str:
    """Build the persistent local HTML shell loading bundled KaTeX assets offline."""
    kdir = (katex_dir or get_katex_dir()).resolve()
    katex_css_url = (kdir / "katex.min.css").as_uri()
    katex_js_url = (kdir / "katex.min.js").as_uri()
    katex_available = (kdir / "katex.min.js").exists() and (kdir / "katex.min.css").exists()

    css_link = f'<link rel="stylesheet" href="{katex_css_url}">' if katex_available else ""
    js_script = f'<script src="{katex_js_url}"></script>' if katex_available else ""
    initial_theme = "dark" if theme == "dark" else "light"
    initial_size = max(11, min(30, int(font_size)))

    return f"""<!DOCTYPE html>
<html lang="zh-CN" data-theme="{initial_theme}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' file:; style-src 'unsafe-inline' file:; font-src file: data:; img-src file: data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SciRead Translation</title>
{css_link}
<style>
  :root {{
    --bg: #fbfaf7;
    --surface: #f2efe8;
    --text: #1f252c;
    --muted: #5c6672;
    --accent: #2c5e8a;
    --border: #dfdbd0;
    --code-bg: #f1efe9;
    --table-head: #ebe7dc;
    --table-stripe: #f6f4ef;
    --quote-border: #3a72a4;
    --quote-bg: #f2f5f8;
    --warn-bg: #fff5e1;
    --warn-border: #e5b961;
    --warn-text: #7a5200;
    --err-bg: #fdf0ef;
    --err-border: #e09a96;
    --err-text: #8c231c;
    --info-bg: #eef4fa;
    --info-border: #a6c4e0;
    --info-text: #1f4d78;
    --badge-bg: #fff0d1;
    --badge-text: #8a5600;
    --badge-border: #e8c780;
    --font-size: {initial_size}px;
  }}

  html[data-theme="dark"] {{
    --bg: #1b1f26;
    --surface: #232832;
    --text: #dce1e8;
    --muted: #939ead;
    --accent: #6ea8dc;
    --border: #323946;
    --code-bg: #252b35;
    --table-head: #272d38;
    --table-stripe: #20252e;
    --quote-border: #5a94c9;
    --quote-bg: #212833;
    --warn-bg: #352b18;
    --warn-border: #7a5e23;
    --warn-text: #f0ca7d;
    --err-bg: #382020;
    --err-border: #7d3a37;
    --err-text: #f2a29d;
    --info-bg: #1e2a38;
    --info-border: #385878;
    --info-text: #9ec8f0;
    --badge-bg: #3b2f17;
    --badge-text: #f2ca79;
    --badge-border: #7d5f24;
  }}

  * {{
    box-sizing: border-box;
  }}

  html, body {{
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: var(--font-size);
    line-height: 1.78;
    -webkit-font-smoothing: antialiased;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }}

  #page-wrap {{
    max-width: 820px;
    margin: 0 auto;
    padding: 20px 28px 64px 28px;
  }}

  #banner {{
    display: none;
    margin-bottom: 18px;
    padding: 10px 14px;
    border-radius: 6px;
    border: 1px solid var(--info-border);
    background: var(--info-bg);
    color: var(--info-text);
    font-size: 0.88em;
    line-height: 1.5;
  }}
  #banner.show {{ display: block; }}
  #banner.warn {{
    background: var(--warn-bg);
    border-color: var(--warn-border);
    color: var(--warn-text);
  }}
  #banner.error {{
    background: var(--err-bg);
    border-color: var(--err-border);
    color: var(--err-text);
  }}
  #banner strong {{
    font-weight: 600;
  }}
  #banner .banner-detail {{
    margin-top: 2px;
    opacity: 0.92;
  }}

  #meta-line {{
    display: none;
    margin-bottom: 14px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
    font-size: 0.78em;
    color: var(--muted);
    letter-spacing: 0.01em;
  }}
  #meta-line.show {{ display: flex; justify-content: space-between; align-items: center; gap: 12px; }}

  #content h1, #content h2, #content h3, #content h4 {{
    line-height: 1.38;
    margin-top: 1.25em;
    margin-bottom: 0.55em;
    font-weight: 650;
    color: var(--text);
  }}
  #content h1 {{ font-size: 1.42em; border-bottom: 1px solid var(--border); padding-bottom: 0.25em; }}
  #content h2 {{ font-size: 1.24em; }}
  #content h3 {{ font-size: 1.10em; }}
  #content h4 {{ font-size: 1.02em; }}

  #content p {{
    margin: 0 0 0.88em 0;
    text-align: justify;
    text-justify: inter-ideograph;
  }}

  #content ul, #content ol {{
    margin: 0.35em 0 0.9em 0;
    padding-left: 1.65em;
  }}
  #content li {{
    margin-bottom: 0.28em;
  }}

  #content blockquote {{
    margin: 0.9em 0;
    padding: 0.55em 1em;
    border-left: 3.5px solid var(--quote-border);
    background: var(--quote-bg);
    border-radius: 0 4px 4px 0;
    color: var(--text);
  }}
  #content blockquote p:last-child {{
    margin-bottom: 0;
  }}

  #content code {{
    font-family: "Cascadia Code", "JetBrains Mono", "Consolas", monospace;
    font-size: 0.88em;
    background: var(--code-bg);
    padding: 0.12em 0.36em;
    border-radius: 3px;
  }}
  #content pre {{
    background: var(--code-bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 12px 14px;
    overflow-x: auto;
    line-height: 1.5;
  }}
  #content pre code {{
    background: transparent;
    padding: 0;
  }}

  #content table {{
    width: 100%;
    border-collapse: collapse;
    margin: 1em 0;
    font-size: 0.92em;
    display: block;
    overflow-x: auto;
  }}
  #content th, #content td {{
    border: 1px solid var(--border);
    padding: 6px 10px;
    text-align: left;
    vertical-align: top;
  }}
  #content th {{
    background: var(--table-head);
    font-weight: 600;
  }}
  #content tr:nth-child(even) td {{
    background: var(--table-stripe);
  }}

  #content hr {{
    border: none;
    border-top: 1px solid var(--border);
    margin: 1.3em 0;
  }}

  .math-display {{
    display: block;
    margin: 0.95em 0;
    padding: 0.35em 0.5em;
    overflow-x: auto;
    overflow-y: hidden;
    text-align: center;
  }}
  .math-inline {{
    display: inline;
  }}
  .katex-display {{
    margin: 0.15em 0 !important;
  }}
  .katex {{
    font-size: 1.04em;
  }}
  .math-fallback {{
    font-family: "Cascadia Code", "Consolas", monospace;
    font-size: 0.9em;
    color: var(--warn-text);
    background: var(--warn-bg);
    padding: 1px 4px;
    border-radius: 3px;
  }}

  .uncertain-badge {{
    display: inline-block;
    padding: 0 5px;
    border-radius: 3px;
    background: var(--badge-bg);
    color: var(--badge-text);
    border: 1px solid var(--badge-border);
    font-size: 0.88em;
    font-weight: 500;
  }}

  .streaming-cursor::after {{
    content: "▍";
    display: inline-block;
    margin-left: 2px;
    color: var(--accent);
    animation: blink 0.9s steps(2, start) infinite;
  }}
  @keyframes blink {{
    to {{ visibility: hidden; }}
  }}

  #empty-state {{
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    min-height: 62vh;
    color: var(--muted);
    padding: 24px;
  }}
  #empty-state .empty-icon {{
    font-size: 2.2em;
    margin-bottom: 10px;
    opacity: 0.65;
  }}
  #empty-state .empty-title {{
    font-size: 1.08em;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 6px;
  }}
  #empty-state .empty-sub {{
    font-size: 0.9em;
    max-width: 420px;
    line-height: 1.6;
  }}

  /* Subtle scrollbars */
  ::-webkit-scrollbar {{ width: 9px; height: 9px; }}
  ::-webkit-scrollbar-track {{ background: transparent; }}
  ::-webkit-scrollbar-thumb {{ background: rgba(128,128,128,0.28); border-radius: 5px; }}
  ::-webkit-scrollbar-thumb:hover {{ background: rgba(128,128,128,0.45); }}
</style>
</head>
<body>
<div id="page-wrap">
  <div id="banner"><strong id="banner-title"></strong><div class="banner-detail" id="banner-detail"></div></div>
  <div id="meta-line"><span id="meta-left"></span><span id="meta-right"></span></div>
  <div id="content"></div>
  <div id="empty-state">
    <div class="empty-icon">∑</div>
    <div class="empty-title">准备就绪</div>
    <div class="empty-sub">打开 PDF 文献后，点击“翻译当前页”或开启“自动翻译”，即可在此查看带 KaTeX 数学公式渲染的高清中文译文。</div>
  </div>
</div>
{js_script}
<script>
(function() {{
  function renderMathIn(root) {{
    var nodes = root.querySelectorAll('[data-tex]');
    var hasKatex = (typeof window.katex !== 'undefined' && typeof window.katex.render === 'function');
    for (var i = 0; i < nodes.length; i++) {{
      var el = nodes[i];
      var tex = el.getAttribute('data-tex') || '';
      var isDisplay = el.getAttribute('data-display') === '1';
      if (!hasKatex) {{
        el.classList.add('math-fallback');
        el.textContent = isDisplay ? '$$' + tex + '$$' : '$' + tex + '$';
        continue;
      }}
      try {{
        window.katex.render(tex, el, {{
          displayMode: isDisplay,
          throwOnError: false,
          strict: false,
          trust: false,
          errorColor: '#c0392b'
        }});
      }} catch (err) {{
        el.classList.add('math-fallback');
        el.textContent = isDisplay ? '$$' + tex + '$$' : '$' + tex + '$';
      }}
    }}
  }}

  window.SciRead = {{
    setTheme: function(theme) {{
      document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    }},
    setFontSize: function(px) {{
      var v = Math.max(11, Math.min(30, parseInt(px, 10) || 15));
      document.documentElement.style.setProperty('--font-size', v + 'px');
    }},
    setMeta: function(leftText, rightText) {{
      var line = document.getElementById('meta-line');
      if (!leftText && !rightText) {{
        line.classList.remove('show');
        return;
      }}
      document.getElementById('meta-left').textContent = leftText || '';
      document.getElementById('meta-right').textContent = rightText || '';
      line.classList.add('show');
    }},
    setBanner: function(kind, title, detail) {{
      var b = document.getElementById('banner');
      if (!title && !detail) {{
        b.className = '';
        return;
      }}
      b.className = 'show' + (kind === 'warn' ? ' warn' : kind === 'error' ? ' error' : '');
      document.getElementById('banner-title').textContent = title || '';
      document.getElementById('banner-detail').textContent = detail || '';
    }},
    setEmpty: function(title, sub) {{
      document.getElementById('content').innerHTML = '';
      document.getElementById('content').classList.remove('streaming-cursor');
      var es = document.getElementById('empty-state');
      es.style.display = 'flex';
      es.querySelector('.empty-title').textContent = title || '';
      es.querySelector('.empty-sub').textContent = sub || '';
    }},
    setContent: function(htmlFragment, isStreaming, keepScroll) {{
      var scrollY = keepScroll ? window.scrollY : 0;
      var es = document.getElementById('empty-state');
      var content = document.getElementById('content');
      es.style.display = 'none';
      content.innerHTML = htmlFragment || '';
      if (isStreaming) {{
        content.classList.add('streaming-cursor');
      }} else {{
        content.classList.remove('streaming-cursor');
      }}
      renderMathIn(content);
      if (keepScroll) {{
        window.scrollTo(0, scrollY);
      }} else {{
        window.scrollTo(0, 0);
      }}
    }},
    getSelectionText: function() {{
      var sel = window.getSelection();
      return sel ? sel.toString() : '';
    }}
  }};
}})();
</script>
</body>
</html>
"""


def js_call(method: str, *args: object) -> str:
    """Safely encode a JS call to `window.SciRead.<method>(...)`."""
    encoded = ", ".join(json.dumps(a, ensure_ascii=False) for a in args)
    return f"if (window.SciRead) {{ window.SciRead.{method}({encoded}); }}"

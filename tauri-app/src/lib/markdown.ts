import { marked } from "marked";

declare global {
  interface Window {
    katex?: {
      renderToString: (
        tex: string,
        opts: { displayMode?: boolean; throwOnError?: boolean; strict?: string; trust?: boolean },
      ) => string;
    };
  }
}

type MathKind = "display" | "inline";

const ENV_ALT =
  "equation\\*?|align\\*?|gather\\*?|multline\\*?|eqnarray\\*?|flalign\\*?|alignat\\*?|cases|matrix|pmatrix|bmatrix|vmatrix|Vmatrix|array";

const FENCE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const INLINE_CODE_RE = /(`[^`\n]+`)/g;
const DISPLAY_DOLLAR_RE = /\$\$([\s\S]+?)\$\$/g;
const DISPLAY_BRACKET_RE = /\\\[([\s\S]+?)\\\]/g;
const DISPLAY_ENV_RE = new RegExp(`(\\\\begin\\{(${ENV_ALT})\\}[\\s\\S]*?\\\\end\\{\\2\\})`, "g");
const INLINE_PAREN_RE = /\\\(([\s\S]+?)\\\)/g;
const INLINE_DOLLAR_RE =
  /(?<!\\)(?<!\$)\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)(?<!\\)\$(?!\$)/g;
const UNCERTAIN_MARKER_RE = /(\[(?:无法可靠识别|公式待核对)[^\]]*\])/g;

const MATH_TOKEN_PREFIX = "\x00SCIREADMATH";
const CODE_TOKEN_PREFIX = "\x00SCIREADCODE";

marked.setOptions({
  breaks: false,
  gfm: true,
});

function sanitizeMathTex(tex: string): string {
  return tex
    .trim()
    .replace(/\\begin\{eqnarray\*?\}/g, "\\begin{aligned}")
    .replace(/\\end\{eqnarray\*?\}/g, "\\end{aligned}");
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderLatex(kind: MathKind, tex: string): string {
  const katex = window.katex;
  if (katex) {
    try {
      const rendered = katex.renderToString(tex, {
        displayMode: kind === "display",
        throwOnError: false,
        strict: "ignore",
        trust: false,
      });
      if (kind === "display") {
        return `<div class="katex-display-wrap">${rendered}</div>`;
      }
      return rendered;
    } catch {
      // fall through to escaped preview
    }
  }
  const delim = kind === "display" ? `$$\n${tex}\n$$` : `$${tex}$`;
  return kind === "display"
    ? `<pre class="math-fallback">${escapeHtml(delim)}</pre>`
    : `<code class="math-fallback">${escapeHtml(delim)}</code>`;
}

export function renderMarkdownWithKatex(mdText: string): string {
  if (!mdText || !mdText.trim()) return "";

  let text = mdText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const codeStore: string[] = [];
  const mathStore: Array<{ kind: MathKind; tex: string }> = [];

  const saveCode = (match: string) => {
    const idx = codeStore.length;
    codeStore.push(match);
    return `${CODE_TOKEN_PREFIX}${idx}\x00`;
  };

  const saveMath = (kind: MathKind, tex: string) => {
    const idx = mathStore.length;
    mathStore.push({ kind, tex: sanitizeMathTex(tex) });
    if (kind === "display") {
      return `\n\n${MATH_TOKEN_PREFIX}${idx}\x00\n\n`;
    }
    return `${MATH_TOKEN_PREFIX}${idx}\x00`;
  };

  // 1. Protect code fences & inline code
  text = text.replace(FENCE_RE, saveCode);
  text = text.replace(INLINE_CODE_RE, saveCode);

  // 2. Protect display math first
  text = text.replace(DISPLAY_DOLLAR_RE, (_, inner: string) => saveMath("display", inner));
  text = text.replace(DISPLAY_BRACKET_RE, (_, inner: string) => saveMath("display", inner));
  text = text.replace(DISPLAY_ENV_RE, (full: string) => saveMath("display", full));

  // 3. Protect inline math
  text = text.replace(INLINE_PAREN_RE, (_, inner: string) => saveMath("inline", inner));
  text = text.replace(INLINE_DOLLAR_RE, (_, inner: string) => saveMath("inline", inner));

  // 4. Restore code blocks so marked renders them cleanly
  text = text.replace(/\x00SCIREADCODE(\d+)\x00/g, (_, idx: string) => codeStore[Number(idx)] ?? "");

  // 5. Parse Markdown
  let html = marked.parse(text) as string;

  // 6. Highlight uncertainty markers produced by our STEM prompt
  html = html.replace(
    UNCERTAIN_MARKER_RE,
    '<span class="uncertain-badge">$1</span>',
  );

  // 7. Replace math placeholders with offline KaTeX HTML (unwrap lone <p> around display math)
  html = html.replace(
    /<p>\s*\x00SCIREADMATH(\d+)\x00\s*<\/p>/g,
    (_, idx: string) => {
      const item = mathStore[Number(idx)];
      if (!item) return "";
      return renderLatex(item.kind, item.tex);
    },
  );
  html = html.replace(/\x00SCIREADMATH(\d+)\x00/g, (_, idx: string) => {
    const item = mathStore[Number(idx)];
    if (!item) return "";
    return renderLatex(item.kind, item.tex);
  });

  return html;
}

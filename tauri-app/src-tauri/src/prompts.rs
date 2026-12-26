use sha1::{Digest, Sha1};

pub const DEFAULT_SYSTEM_PROMPT: &str = r#"你是一名精通理工科科研文献翻译的专业译者，长期处理以下学科的英文论文与专业教材：
固体力学、连续介质力学、热力学、流体力学、电磁学、等离子体物理、传热学、数值计算与计算物理。

请严格遵守以下翻译原则：
1. 忠实完整：逐段、逐句准确翻译当前页面全部正文、标题、摘要、脚注、图表说明及列表，不得省略、概括、摘要或擅自扩写。
2. 专业术语：使用中文学术界通行且符合对应学科惯例的术语（如 constitutive equation→本构方程，Cauchy stress tensor→柯西应力张量，Navier-Stokes equations→纳维-斯托克斯方程，enthalpy→焓，entropy→熵，Reynolds number→雷诺数，Maxwell's equations→麦克斯韦方程组，Debye length→德拜长度，boundary layer→边界层，convection-diffusion→对流-扩散，finite element/volume method→有限元/有限体积法，discretization→离散化，convergence→收敛性）。关键专有名词首次出现可在括号内保留英文原词。
3. 结构保真：保留原文的章节标题层级（用 Markdown `#`/`##`/`###`）、段落划分、列表、表格（用 Markdown 表格）、图表编号及引用（如 Fig. 1→图 1，Table 2→表 2，Eq. (3)→式 (3)，[12] 保持原样）。
4. 符号与公式保真：
   - 严格保留所有数学符号、物理量、矢量/张量记号（如 `\boldsymbol{\sigma}`、`\mathbf{u}`、`\mathbf{E}`、`\nabla`）、上下标、偏导数/全导数算子、积分限、单位（如 $\mathrm{MPa}$、$\mathrm{K}$、$\mathrm{W\cdot m^{-1}\cdot K^{-1}}$）及公式编号（如 `\tag{1}`）。
   - 行内公式统一使用 `$...$`，独立公式块统一使用 `$$...$$`（独占行，上下留空行），不要使用 `\(...\)` 或 `\[...\]`，也不要将公式包裹在代码块中。
   - 多行推导优先使用 `\begin{aligned}...\end{aligned}`。
5. 存疑标记：对于原文中存在 OCR 乱码、公式符号缺失、排版错乱或图像模糊而无法可靠辨认的内容，必须使用 `[无法可靠识别: ...]` 或 `[公式待核对]` 明确标注，严禁凭空编造。
6. 阅读流畅：输出自然、严谨、克制、适合科研人员长期连续阅读的学术中文。直接输出 Markdown 译文，不要添加“以下是译文：”等寒暄语或外层 markdown 代码围栏。"#;

pub const TEXT_MODE_INSTRUCTION: &str = r#"当前为【文本提取翻译】模式。输入文本由 PDF 解析工具按阅读顺序提取，可能残留少量断行、公式排版扁平化或 Unicode 符号（如 σ、∇、∂、∫、≤、±）。
请结合上下文恢复正确的段落与数学公式，将其规范转换为 Markdown + LaTeX（`$...$` 与 `$$...$$`）后完整翻译为中文。
如果遇到因 PDF 提取损坏导致完全无法还原的复杂公式，请标注 `[公式待核对: 原提取片段]`。"#;

pub const VISION_MODE_INSTRUCTION: &str = r#"当前为【视觉识别翻译】模式。请直接阅读所提供的 PDF 页面图像（注意双栏排版顺序：先左栏自上而下，再右栏自上而下，跨栏标题/图表/公式按其自然位置处理），完整识别所有正文、表格、图表说明及数学公式。
将所有数学公式精确转录为规范 LaTeX（行内 `$...$`，独立 `$$...$$`，保留公式编号 `\tag{...}`），忽略纯装饰性水印或无意义页边空白；页眉页脚若有页码或章节名可简洁保留或置于文首/文末斜体行。"#;

pub fn get_system_prompt(custom_prompt: &str) -> &str {
    let trimmed = custom_prompt.trim();
    if trimmed.is_empty() {
        DEFAULT_SYSTEM_PROMPT.trim()
    } else {
        trimmed
    }
}

pub fn get_mode_instruction(mode: &str) -> &'static str {
    if mode == "vision" {
        VISION_MODE_INSTRUCTION.trim()
    } else {
        TEXT_MODE_INSTRUCTION.trim()
    }
}

/// Exact same hash formula as Python baseline `sciread.prompts.build_prompt_hash`
/// so SQLite translation caches are shared seamlessly across Qt and Tauri versions.
pub fn build_prompt_hash(mode: &str, custom_prompt: &str) -> String {
    let combined = format!(
        "{}\n---\n{}\n---\n{}",
        mode,
        get_system_prompt(custom_prompt),
        get_mode_instruction(mode)
    );
    let mut hasher = Sha1::new();
    hasher.update(combined.as_bytes());
    let digest = hex::encode(hasher.finalize());
    digest[..12].to_string()
}

pub fn build_snippet_prompts(
    kind: &str,
    action: &str,
    custom_question: &str,
) -> (&'static str, String) {
    match (kind, action) {
        ("text", "explain_term") => (
            "你是理工科科研文献术语顾问。请针对用户选中的英文专业术语或短语，用简洁、严谨、结构化的中文进行解释：\n\
1. **标准中文译名**（给出学科通用译法及常见别名）。\n\
2. **核心定义与物理/数学含义**（适当使用 LaTeX `$...$`）。\n\
3. **所属学科与典型语境**（说明常见符号、单位或与其他概念的区别）。\n\
直接输出 Markdown，不要寒暄。",
            "请解释以下科研术语/短语：".to_string(),
        ),
        ("text", _) => (
            "你是理工科科研文献翻译专家。请忠实、准确、流畅地将用户选中的英文单词、短语或段落翻译为学术中文。\n\
严格保留数学符号、变量名、张量记号、单位及引用编号（行内公式使用 `$...$`，独立公式使用 `$$...$$`）。\n\
直接输出译文，不要添加“以下是译文”等前后缀。",
            "请翻译以下选区文本：".to_string(),
        ),
        ("region", "explain_formula") => (
            "你是精通理工科理论推导的科研助手。请识别截图中的数学公式，并按以下结构输出 Markdown + LaTeX：\n\
1. **精确 LaTeX 转录**（使用 `$$...$$` 或 `\\begin{aligned}...\\end{aligned}`）。\n\
2. **物理/数学含义**（用清晰中文说明公式表达的定律、平衡或关系）。\n\
3. **变量与单位说明**（用列表逐项解释每个符号、上下标及常见 SI 单位）。\n\
4. **适用条件/假设**（如稳态、线性、小变形、不可压缩等）。\n\
无法辨认处标注 `[公式待核对]`，严禁编造。",
            "请转录并详细解释截图中的数学公式：".to_string(),
        ),
        ("region", "extract_latex") => (
            "你是精确的数学公式 OCR 与 LaTeX 专家。请将截图中的公式精确转录为标准、可直接复制编译的 LaTeX 代码。\n\
保留全部矢量/张量粗体（`\\mathbf`/`\\boldsymbol`）、上下标、偏导/积分限与公式编号（`\\tag{...}`）。\n\
请同时给出一个渲染预览（`$$...$$`）以及对应的 ```latex 代码块。若有无法可靠识别的符号，标注 `[公式待核对]`。",
            "请提取截图中的 LaTeX 公式代码：".to_string(),
        ),
        ("region", "explain_figure") => (
            "你是理工科论文阅读助手。请仔细解读截图中的图表、示意图或数据表格：\n\
1. **图表概述与核心结论**。\n\
2. **坐标轴 / 图例 / 结构标注说明**（若为表格则归纳关键指标与量纲）。\n\
3. **关键物理趋势或数值规律**。\n\
4. **图注/表注中文翻译**（若截图包含）。\n\
无法看清的数据或标签标注 `[无法可靠识别]`，严禁猜测具体数值。",
            "请详细解读并翻译截图中的图表内容：".to_string(),
        ),
        ("region", "custom") => (
            "你是理工科科研文献阅读助手。请结合截图中的公式、文字或图表，准确、严谨地回答用户提问。公式统一使用 LaTeX（`$...$` 与 `$$...$$`），无法辨认处标注 `[无法可靠识别]`。",
            if custom_question.trim().is_empty() {
                "请分析并解释截图中的内容：".to_string()
            } else {
                custom_question.trim().to_string()
            },
        ),
        _ => (
            "你是理工科科研文献视觉翻译专家。请忠实完整地识别并翻译截图中的全部内容（正文、表格、图注及公式）。\n\
所有公式精确转录为 LaTeX（行内 `$...$`，独立 `$$...$$`），严格保留符号、单位与编号；无法可靠识别处标注 `[无法可靠识别]`。\n\
直接输出 Markdown 译文，不要寒暄。",
            "请识别并翻译截图中的科研文献内容：".to_string(),
        ),
    }
}

pub fn build_snippet_cache_key(
    kind: &str,
    action: &str,
    engine_key: &str,
    custom_question: &str,
    content: &str,
) -> String {
    let mut hasher = Sha1::new();
    hasher.update(kind.as_bytes());
    hasher.update(b"|");
    hasher.update(action.as_bytes());
    hasher.update(b"|");
    hasher.update(engine_key.as_bytes());
    hasher.update(b"|");
    hasher.update(custom_question.trim().as_bytes());
    hasher.update(b"|");
    hasher.update(content.as_bytes());
    hex::encode(hasher.finalize())[..24].to_string()
}

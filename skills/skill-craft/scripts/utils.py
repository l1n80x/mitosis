"""Shared utilities for skill-craft scripts."""

from __future__ import annotations

import os
import re
from pathlib import Path

ALLOWED_CODEX_FRONTMATTER_KEYS = frozenset({
    "name",
    "description",
    "metadata",
    "license",
    "allowed-tools",
})

EXECUTABLE_SHELL_LANGS = frozenset({"bash", "sh", "zsh"})

CLAUDE_HOST_VARS = (
    "CLAUDE_PLUGIN_ROOT",
    "CLAUDE_SKILL_DIR",
    "CLAUDE_SESSION_ID",
    "CLAUDE_PROJECT_DIR",
    "ARGUMENTS",
)

CLAUDE_HOST_VAR_RE = re.compile(
    r"(?<!\\)\$(?:\{(?P<braced>"
    + "|".join(CLAUDE_HOST_VARS)
    + r")(?P<op>:[-=?+]|[-=?+/}]|##?|%%?)|(?P<bare>"
    + "|".join(CLAUDE_HOST_VARS)
    + r")\b)"
)

_COMPAT_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_COMPAT_NEG_HEADING_RE = re.compile(
    r"\b(?:anti-?patterns?|wrong|incorrect|bad|forbidden|counter-?examples?|don't|do\s+not)\b",
    re.IGNORECASE,
)
_COMPAT_POS_HEADING_RE = re.compile(
    r"\b(?:right|correct|good|portable|preferred|recommended|do\s+this|fix)\b",
    re.IGNORECASE,
)
_COMPAT_NEG_LEADIN_RE = re.compile(
    r"(?:^\s*(?:[-*]\s*)?(?:\*\*|__)?(?:wrong|bad|incorrect|anti-?pattern|don't|do\s+not)\b|"
    r"\b(?:forbidden\s+pattern|anti-?pattern|counter-?example)\b)",
    re.IGNORECASE,
)
_COMPAT_CONFIG_TARGET_RE = re.compile(
    r'(?:^|[\s"\x27=/<>-])(?:settings(?:\.local)?|[\w.-]*hooks)\.json\b',
    re.IGNORECASE,
)
_COMPAT_HEREDOC_RE = re.compile(
    r'<<[-~]?\s*(?:([\x27"])(?P<qdelim>[^\x27"]+)\1|(?P<udelim>[A-Za-z_][A-Za-z0-9_]*))'
)
_COMPAT_FALLBACK_CUE_RE = re.compile(
    r"\b(?:codex|hermes|cursor|fallback|fall\s+back|unset|not\s+set|unavailable|absent|"
    r"substitute|replace|instead|otherwise|unpacked|bare\s+shell|portable|if\s+empty)\b",
    re.IGNORECASE,
)
_COMPAT_FALLBACK_SUBJECT_RE = re.compile(
    r"(?:\b(?:CLAUDE_PLUGIN_ROOT|CLAUDE_SKILL_DIR|CLAUDE_SESSION_ID|CLAUDE_PROJECT_DIR|ARGUMENTS|"
    r"codex|hermes|cursor|plugin\s+root|skill\s+dir(?:ectory)?|project\s+dir(?:ectory)?|"
    r"session\s+id|script\s+path|checkout)\b|\.agents/skills|\$ARGUMENTS)",
    re.IGNORECASE,
)


def is_agents_skills_projection(path) -> bool:
    """Return True when lexical skill path lives under a .agents/skills/ projection."""
    lexical = Path(os.path.normpath(os.fspath(Path(path).expanduser().absolute()))).as_posix()
    return "/.agents/skills/" in lexical or lexical.endswith("/.agents/skills")


def inspect_codex_host_compat(
    content: str,
    *,
    skill_label: str = "SKILL.md",
    check_frontmatter_keys: bool = True,
):
    """Inspect SKILL.md text for Codex / .agents/skills host-portability violations."""
    findings = []
    normalized = content.lstrip("\ufeff").replace("\r\n", "\n")
    lines = normalized.split("\n")

    fm_keys = {}
    body_start = 0
    if lines and lines[0].strip() == "---":
        closing = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
        if closing is not None:
            body_start = closing + 1
            for i in range(1, closing):
                m_key = re.match(r"^([A-Za-z0-9_-]+)\s*:", lines[i])
                if m_key:
                    fm_keys[m_key.group(1)] = i + 1

    if check_frontmatter_keys and fm_keys:
        unexpected = sorted(k for k in fm_keys if k not in ALLOWED_CODEX_FRONTMATTER_KEYS)
        if unexpected:
            first_line = min(fm_keys[k] for k in unexpected)
            findings.append({
                "line": first_line,
                "code": "codex-frontmatter-key",
                "token": ", ".join(unexpected),
                "message": (
                    f"{skill_label}:{first_line}: Codex-unsupported frontmatter "
                    f"key(s): {', '.join(unexpected)} "
                    f"(allowed: {', '.join(sorted(ALLOWED_CODEX_FRONTMATTER_KEYS))})"
                ),
            })

    fences = []
    in_fence = False
    fence_marker = ""
    fence_lang = ""
    fence_open_idx = 0
    heading_stack = []
    fence_line_indices = set()

    idx = body_start
    while idx < len(lines):
        line = lines[idx]
        if not in_fence:
            m_fence = re.match(r"^(`{3,}|~{3,})([^\r\n]*)$", line)
            if m_fence:
                in_fence = True
                fence_marker = m_fence.group(1)
                info = m_fence.group(2).strip()
                fence_lang = info.split()[0].lower() if info else ""
                fence_open_idx = idx
                fence_line_indices.add(idx)
                idx += 1
                continue
            m_head = _COMPAT_HEADING_RE.match(line)
            if m_head:
                level = len(m_head.group(1))
                title = m_head.group(2)
                while heading_stack and heading_stack[-1][0] >= level:
                    heading_stack.pop()
                heading_stack.append((level, title))
        else:
            fence_line_indices.add(idx)
            if re.match(rf"^{re.escape(fence_marker[0])}{{{len(fence_marker)},}}\s*$", line):
                fences.append({
                    "open_idx": fence_open_idx,
                    "close_idx": idx,
                    "lang": fence_lang,
                    "headings": list(heading_stack),
                })
                in_fence = False
        idx += 1

    def _in_negative_section(headings, open_idx: int) -> bool:
        neg_active = False
        for _lvl, title in headings:
            if _COMPAT_POS_HEADING_RE.search(title) and not _COMPAT_NEG_HEADING_RE.search(title):
                neg_active = False
            elif _COMPAT_NEG_HEADING_RE.search(title):
                neg_active = True
        if neg_active:
            return True
        pre_lines = []
        scan = open_idx - 1
        while scan >= body_start and len(pre_lines) < 3:
            if scan in fence_line_indices:
                break
            stripped = lines[scan].strip()
            if stripped:
                if _COMPAT_HEADING_RE.match(stripped):
                    break
                pre_lines.append(stripped)
            scan -= 1
        return any(_COMPAT_NEG_LEADIN_RE.search(p) for p in pre_lines)

    def _has_nearby_prose_fallback(open_idx: int, close_idx: int, var_name: str) -> bool:
        window_indices = list(range(max(body_start, open_idx - 5), open_idx)) + list(
            range(close_idx + 1, min(len(lines), close_idx + 6))
        )
        prose_lines = [
            lines[i] for i in window_indices
            if i not in fence_line_indices and lines[i].strip()
        ]
        if not prose_lines:
            return False
        joined = " ".join(prose_lines)
        return bool(
            _COMPAT_FALLBACK_CUE_RE.search(joined)
            and (var_name in joined or _COMPAT_FALLBACK_SUBJECT_RE.search(joined))
        )

    for fence in fences:
        open_idx = fence["open_idx"]
        close_idx = fence["close_idx"]
        lang = fence["lang"]
        body_slice = lines[open_idx + 1 : close_idx]
        first_nonblank = next((ln.lstrip() for ln in body_slice if ln.strip()), "")
        is_exec_shell = lang in EXECUTABLE_SHELL_LANGS or (lang == "" and first_nonblank.startswith("#!"))
        if not is_exec_shell or _in_negative_section(fence["headings"], open_idx):
            continue

        heredoc_delim = None
        heredoc_is_config = False
        guarded_in_fence = set()

        for offset, raw_line in enumerate(body_slice, start=1):
            line_no = open_idx + 1 + offset
            if heredoc_delim is not None:
                if raw_line.strip() == heredoc_delim:
                    heredoc_delim = None
                    heredoc_is_config = False
                    continue
                if heredoc_is_config:
                    continue
            else:
                if raw_line.lstrip().startswith("#") and not raw_line.lstrip().startswith("#!"):
                    continue

            line_targets_config = bool(_COMPAT_CONFIG_TARGET_RE.search(raw_line))
            m_hd = _COMPAT_HEREDOC_RE.search(raw_line) if heredoc_delim is None else None

            if not line_targets_config:
                m_assign = re.match(
                    r"^\s*(?:export\s+|local\s+)?(" + "|".join(CLAUDE_HOST_VARS) + r")=(.*)$",
                    raw_line,
                )
                for m_var in CLAUDE_HOST_VAR_RE.finditer(raw_line):
                    var_name = m_var.group("braced") or m_var.group("bare")
                    op = m_var.group("op") or ""
                    if op in (":-", "-", ":=", "="):
                        continue
                    if var_name in guarded_in_fence:
                        continue
                    if _has_nearby_prose_fallback(open_idx, close_idx, var_name):
                        continue
                    token = f"${{{var_name}}}" if m_var.group("braced") else f"${var_name}"
                    hint = (
                        "; rewrite to $(pwd) or an explicit path, or guard with ${VAR:-fallback}"
                        if var_name == "CLAUDE_PROJECT_DIR"
                        else "; guard with ${VAR:-fallback} or resolve portable path for Codex"
                    )
                    findings.append({
                        "line": line_no,
                        "code": "unportable-claude-var",
                        "token": token,
                        "lang": lang or "shebang",
                        "message": (
                            f"{skill_label}:{line_no}: executable {lang or 'shebang'} fence contains "
                            f"unguarded Claude-only substitution {token}{hint}"
                        ),
                    })
                if m_assign:
                    assigned_var = m_assign.group(1)
                    rhs = m_assign.group(2)
                    has_unguarded_self = any(
                        (mv.group("braced") or mv.group("bare")) == assigned_var
                        and (mv.group("op") or "") not in (":-", "-", ":=", "=")
                        for mv in CLAUDE_HOST_VAR_RE.finditer(rhs)
                    )
                    if not has_unguarded_self:
                        guarded_in_fence.add(assigned_var)

            if m_hd is not None:
                heredoc_delim = m_hd.group("qdelim") or m_hd.group("udelim")
                heredoc_is_config = line_targets_config

    return findings




def is_agents_projection_path(path: Path) -> bool:
    """Return True when lexical skill path lives under a `.agents/skills/` projection."""
    return is_agents_skills_projection(path)


def check_codex_host_compatibility(content: str, *, check_frontmatter_keys: bool = True) -> list[str]:
    """Check a Codex / `.agents/skills` SKILL.md for unguarded Claude-only tokens and keys."""
    return [
        f["message"]
        for f in inspect_codex_host_compat(
            content,
            skill_label="SKILL.md",
            check_frontmatter_keys=check_frontmatter_keys,
        )
    ]


def parse_skill_md(skill_path: Path) -> tuple[str, str, str]:
    """Parse a SKILL.md file, returning (name, description, full_content)."""
    content = (skill_path / "SKILL.md").read_text()
    lines = content.split("\n")

    if lines[0].strip() != "---":
        raise ValueError("SKILL.md missing frontmatter (no opening ---)")

    end_idx = None
    for i, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            end_idx = i
            break

    if end_idx is None:
        raise ValueError("SKILL.md missing frontmatter (no closing ---)")

    name = ""
    description = ""
    frontmatter_lines = lines[1:end_idx]
    i = 0
    while i < len(frontmatter_lines):
        line = frontmatter_lines[i]
        if line.startswith("name:"):
            name = line[len("name:"):].strip().strip('"').strip("'")
        elif line.startswith("description:"):
            value = line[len("description:"):].strip()
            # Handle YAML multiline indicators (>, |, >-, |-)
            if value in (">", "|", ">-", "|-"):
                continuation_lines: list[str] = []
                i += 1
                while i < len(frontmatter_lines) and (frontmatter_lines[i].startswith("  ") or frontmatter_lines[i].startswith("\t")):
                    continuation_lines.append(frontmatter_lines[i].strip())
                    i += 1
                description = " ".join(continuation_lines)
                continue
            else:
                description = value.strip('"').strip("'")
        i += 1

    return name, description, content


def _unquote_yaml_scalar(raw: str) -> str:
    val = raw.strip()
    if len(val) >= 2 and val[0] == '"' and val[-1] == '"':
        inner = val[1:-1]
        return (
            inner.replace("\\n", "\n")
            .replace("\\r", "\r")
            .replace("\\t", "\t")
            .replace('\\"', '"')
            .replace("\\\\", "\\")
        )
    if len(val) >= 2 and val[0] == "'" and val[-1] == "'":
        return val[1:-1].replace("''", "'")
    return val


def parse_frontmatter(content: str) -> dict[str, object]:
    """Zero-dependency YAML frontmatter parser for SKILL.md metadata."""
    normalized = content.lstrip("\ufeff").replace("\r\n", "\n")
    lines = normalized.split("\n")
    if not lines or lines[0].strip() != "---":
        raise ValueError("SKILL.md has no YAML frontmatter")
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        raise ValueError("SKILL.md missing closing --- frontmatter fence")

    fm_lines = lines[1:end_idx]
    for ln_no, ln in enumerate(fm_lines, start=1):
        for ch in ln:
            if not ch.isspace():
                break
            if ch != " ":
                raise ValueError(f"Invalid non-space indentation on frontmatter line {ln_no}")

    data: dict[str, object] = {}
    i = 0
    while i < len(fm_lines):
        raw_line = fm_lines[i]
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        if raw_line[0].isspace():
            raise ValueError(f"Unexpected indented frontmatter line: {raw_line!r}")
        if ":" not in raw_line:
            raise ValueError(f"Malformed frontmatter mapping line: {raw_line!r}")
        key_part, _, rest = raw_line.partition(":")
        key = key_part.strip()
        if not key or not re.fullmatch(r"[A-Za-z0-9_-]+", key):
            raise ValueError(f"Invalid frontmatter key: {key!r}")
        val = rest.strip()
        if re.fullmatch(r"[>|][-+]?[0-9]?", val):
            folded = val.startswith(">")
            keep_trailing = "+" in val
            strip_trailing = "-" in val
            block_lines: list[str] = []
            i += 1
            base_indent: int | None = None
            while i < len(fm_lines):
                cont = fm_lines[i]
                if not cont.strip():
                    block_lines.append("")
                    i += 1
                    continue
                indent = len(cont) - len(cont.lstrip(" "))
                if indent == 0:
                    break
                if base_indent is None:
                    base_indent = indent
                block_lines.append(cont[min(indent, base_indent):])
                i += 1
            while block_lines and block_lines[-1] == "" and not keep_trailing:
                block_lines.pop()
            if folded:
                paragraphs: list[str] = []
                cur: list[str] = []
                for bl in block_lines:
                    if bl == "":
                        if cur:
                            paragraphs.append(" ".join(cur))
                            cur = []
                        paragraphs.append("")
                    else:
                        cur.append(bl.strip())
                if cur:
                    paragraphs.append(" ".join(cur))
                # Collapse adjacent blank-separated paragraphs cleanly
                text_out = re.sub(r"\n+", "\n", "\n".join(p for p in paragraphs if p != "") if "" not in paragraphs else "\n".join(paragraphs))
            else:
                text_out = "\n".join(block_lines)
            if not strip_trailing and not folded and block_lines:
                text_out += "\n"
            data[key] = text_out.strip() if folded else (text_out if not strip_trailing else text_out.rstrip("\n"))
            continue
        elif val == "":
            # Nested mapping or list block: consume indented lines
            nested_lines: list[str] = []
            i += 1
            while i < len(fm_lines):
                cont = fm_lines[i]
                if cont.strip() and not cont.startswith(" "):
                    break
                if cont.strip() and not cont.lstrip().startswith("#"):
                    nested_lines.append(cont.strip())
                i += 1
            if all(nl.startswith("- ") or nl == "-" for nl in nested_lines) and nested_lines:
                data[key] = [_unquote_yaml_scalar(nl[1:].strip()) for nl in nested_lines]
            else:
                sub: dict[str, str] = {}
                for nl in nested_lines:
                    if ":" not in nl:
                        raise ValueError(f"Malformed nested frontmatter line: {nl!r}")
                    sk, _, sv = nl.partition(":")
                    sub[sk.strip()] = _unquote_yaml_scalar(sv)
                data[key] = sub
            continue
        elif val.startswith("[") and val.endswith("]"):
            inner = val[1:-1].strip()
            data[key] = (
                [_unquote_yaml_scalar(part) for part in inner.split(",") if part.strip()]
                if inner
                else []
            )
            i += 1
            continue
        else:
            # Strip unquoted inline comment if preceded by space
            if not (val.startswith('"') or val.startswith("'")):
                val = re.sub(r"\s+#.*$", "", val).strip()
            # Multiline plain scalar continuation
            plain_parts = [_unquote_yaml_scalar(val)]
            i += 1
            while i < len(fm_lines):
                cont = fm_lines[i]
                if not cont.strip():
                    break
                if not cont.startswith(" "):
                    break
                plain_parts.append(cont.strip())
                i += 1
            scalar = " ".join(plain_parts)
            if scalar in ("true", "True"):
                data[key] = True
            elif scalar in ("false", "False"):
                data[key] = False
            elif scalar in ("null", "Null", "~"):
                data[key] = None
            else:
                data[key] = scalar
            continue
    return data

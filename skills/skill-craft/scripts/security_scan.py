#!/usr/bin/env python3
"""
Security Scanner for Claude Code Skills
Validates skills before packaging to prevent secret leakage and security issues.

SINGLE RESPONSIBILITY: Validate skill security before distribution
ARCHITECTURE:
  - Detection Layer: Gitleaks (secrets) + Pattern matching (code smells)
  - Reporting Layer: Simple mode (gate) / Verbose mode (educational)
  - Action Layer: Creates .security-scan-passed marker on clean scan

USAGE:
  python3 -IB "<skill-craft-path>/scripts/security_scan.py" "<absolute-skill-dir>"  # Quick scan
  python3 -IB "<skill-craft-path>/scripts/security_scan.py" "<absolute-skill-dir>" --verbose  # Detailed review
"""

from __future__ import annotations

import sys as _sys
from pathlib import Path as _Path
_SCRIPT_DIR = str(_Path(__file__).resolve().parent)
_ROOT = str(_Path(__file__).resolve().parent.parent)
for _p in (_ROOT, _SCRIPT_DIR):
    if _p not in _sys.path:
        _sys.path.insert(0, _p)

import json
import os
import re
import subprocess
import sys
import shutil
import tempfile
import argparse
import hashlib
from pathlib import Path
from typing import List, Dict, Optional
from datetime import datetime, timezone
from dataclasses import dataclass

SCRIPT_DIR = Path(__file__).resolve().parent
PACKAGE_ROOT = SCRIPT_DIR.parent
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from scripts.packaging_policy import should_exclude

# ANSI color codes
RED = '\033[91m'
YELLOW = '\033[93m'
GREEN = '\033[92m'
BLUE = '\033[94m'
RESET = '\033[0m'


@dataclass
class SecurityIssue:
    """Represents a security issue found during scan"""
    severity: str  # CRITICAL, HIGH, MEDIUM
    category: str  # secrets, unicode, paths, emails, code_patterns
    file_path: str
    line_number: int
    pattern_name: str
    message: str
    matched_text: str
    recommendation: str
    column_number: int = 1


DANGEROUS_UNICODE_RE = re.compile(
    "["
    + "".join(
        chr(cp)
        for cp in (0x115F, 0x1160, 0x180E, 0x3164)
    )
    + f"{chr(0x202A)}-{chr(0x202E)}"
    + f"{chr(0x2061)}-{chr(0x2064)}"
    + f"{chr(0x2066)}-{chr(0x2069)}"
    + f"{chr(0xE0000)}-{chr(0xE007F)}"
    + "]"
)


def _describe_dangerous_codepoint(cp: int) -> tuple[str, str]:
    code = f"U+{cp:04X}"
    if (0x202A <= cp <= 0x202E) or (0x2066 <= cp <= 0x2069):
        return (
            "Trojan-Source Bidi Control",
            f"Dangerous bidirectional control character {code} can reorder rendered code or hide instructions",
        )
    if 0xE0000 <= cp <= 0xE007F:
        return (
            "Unicode Tag Smuggling",
            f"Dangerous Unicode Tag character {code} can smuggle invisible prompt instructions",
        )
    if cp in (0x115F, 0x1160, 0x180E, 0x3164):
        return (
            "Invisible Filler Character",
            f"Dangerous invisible filler character {code} found",
        )
    if 0x2061 <= cp <= 0x2064:
        return (
            "Invisible Math Operator",
            f"Dangerous invisible math operator {code} found",
        )
    return ("Dangerous Invisible Unicode", f"Dangerous Unicode character {code} found")


def scan_file_dangerous_unicode(file_path: Path, skill_path: Path) -> List[SecurityIssue]:
    """Scan a file for Trojan-Source Bidi controls, Unicode Tags, fillers, and invisible math ops."""
    issues: List[SecurityIssue] = []
    try:
        raw_content = file_path.read_bytes()
        if b"\0" in raw_content:
            return []
        content = raw_content.decode("utf-8")
    except (UnicodeDecodeError, OSError):
        return []

    if not DANGEROUS_UNICODE_RE.search(content):
        return []

    rel_path = file_path.relative_to(skill_path).as_posix()
    for line_num, line in enumerate(content.split("\n"), 1):
        if not DANGEROUS_UNICODE_RE.search(line):
            continue
        for col_num, ch in enumerate(line, 1):
            cp = ord(ch)
            if (
                (0x202A <= cp <= 0x202E)
                or (0x2066 <= cp <= 0x2069)
                or (0xE0000 <= cp <= 0xE007F)
                or cp in (0x115F, 0x1160, 0x180E, 0x3164)
                or (0x2061 <= cp <= 0x2064)
            ):
                pattern_name, msg = _describe_dangerous_codepoint(cp)
                issues.append(
                    SecurityIssue(
                        severity="CRITICAL",
                        category="unicode",
                        file_path=rel_path,
                        line_number=line_num,
                        column_number=col_num,
                        pattern_name=pattern_name,
                        message=msg,
                        matched_text=f"U+{cp:04X}",
                        recommendation="Remove Trojan-Source Bidi controls, Unicode Tag characters, and invisible fillers",
                    )
                )
    return issues


def scan_dangerous_unicode(skill_path: Path) -> List[SecurityIssue]:
    """Scan all security-relevant files in a skill directory for dangerous invisible Unicode."""
    skill_path = Path(skill_path).resolve()
    issues: List[SecurityIssue] = []
    for file_path in iter_security_relevant_files(skill_path):
        issues.extend(scan_file_dangerous_unicode(file_path, skill_path))
    return issues


@dataclass(frozen=True)
class GitleaksScanResult:
    """A gitleaks verdict bound to the exact staged bytes it examined."""

    findings: List[Dict]
    content_hash: str


# ============================================================================
# DETECTION LAYER - What to scan for
# ============================================================================

def get_pattern_rules() -> List[Dict]:
    """
    Define regex-based security patterns
    Used when --verbose flag is set for educational review

    NOTE: Patterns below are for DETECTION only, not usage
    """
    return [
        {
            "id": "absolute_user_paths",
            "category": "paths",
            "name": "Absolute User Paths",
            "patterns": [
                r'/[Hh]ome/[a-z_][a-z0-9_-]+/',
                r'/[Uu]sers/[A-Za-z][A-Za-z0-9_-]+/',
                r'C:\\\\Users\\\\[A-Za-z][A-Za-z0-9_-]+\\\\',
            ],
            "severity": "HIGH",
            "message": "Absolute path with username found",
            "recommendation": "Use relative paths or Path(__file__).parent",
        },
        {
            "id": "email_addresses",
            "category": "emails",
            "name": "Email Addresses",
            "patterns": [r'\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b'],
            "severity": "MEDIUM",
            "message": "Email address found",
            "recommendation": "Use placeholders like user@example.com",
            "exceptions": ["example.com", "test.com", "localhost", "noreply@anthropic.com"],
        },
        {
            "id": "insecure_http",
            "category": "urls",
            "name": "Insecure HTTP URLs",
            "patterns": [r'http' r'://(?!localhost|127\.0\.0\.1|0\.0\.0\.0|example\.com)'],
            "severity": "MEDIUM",
            "message": "HTTP (insecure) URL detected",
            "recommendation": "Use HTTPS for external resources",
        },
        {
            "id": "dangerous_code",
            "category": "code_patterns",
            "name": "Dangerous Code Patterns",
            "patterns": [
                r'\bos\.system\s*\(',
                r'subprocess\.[a-z_]+\([^)]*shell\s*=\s*True',
                # Pattern below detects unsafe serialization (for detection only)
                r'import\s+pickle',
                r'pickle\.load',
            ],
            "severity": "HIGH",
            "message": "Potentially dangerous code pattern",
            "recommendation": "Use safe alternatives (subprocess.run with list args, JSON instead of unsafe serialization)",
        },
    ]


def check_gitleaks_installed() -> bool:
    """Check if gitleaks is available"""
    return shutil.which('gitleaks') is not None


def print_gitleaks_installation() -> None:
    """Print gitleaks installation instructions"""
    print(f"\n{YELLOW}⚠️  gitleaks not installed{RESET}")
    print(f"\ngitleaks is the industry-standard tool for detecting secrets.")
    print(f"It's used by GitHub, GitLab, and thousands of companies.\n")
    print(f"{BLUE}Installation:{RESET}")
    print(f"  macOS:     brew install gitleaks")
    print(f"  Linux:     wget https://github.com/gitleaks/gitleaks/releases/download/v8.18.2/gitleaks_8.18.2_linux_x64.tar.gz")
    print(f"             tar -xzf gitleaks_8.18.2_linux_x64.tar.gz && sudo mv gitleaks /usr/local/bin/")
    print(f"  Windows:   scoop install gitleaks")
    print(f"\nAfter installation, run this script again.\n")


def iter_security_relevant_files(skill_path: Path):
    """Yield every file that can ship in either packaging mode.

    Security attestation covers the superset accepted by ``package_skill``:
    normal package files plus the optional root ``evals/`` directory. Build,
    test, and conversation-mining artifacts are excluded by the same shared
    policy the packager uses.
    """
    skill_path = Path(skill_path).resolve()
    for file_path in skill_path.rglob('*'):
        if not file_path.is_file():
            continue
        rel_path = file_path.relative_to(skill_path.parent)
        if should_exclude(rel_path, include_evals=True):
            continue
        yield file_path


def _remap_gitleaks_paths(
    findings: List[Dict], staged_root: Path, original_root: Path
) -> List[Dict]:
    """Replace temporary staging paths with actionable source paths."""
    remapped = []
    for finding in findings:
        updated = dict(finding)
        raw_file = finding.get('File')
        if raw_file:
            reported = Path(raw_file)
            relative = None
            if reported.is_absolute():
                try:
                    relative = reported.relative_to(staged_root)
                except ValueError:
                    pass
            else:
                candidate = reported
                if candidate.parts and candidate.parts[0] == staged_root.name:
                    candidate = Path(*candidate.parts[1:])
                if (staged_root / candidate).exists():
                    relative = candidate
            if relative is not None:
                updated['File'] = relative.as_posix()
        remapped.append(updated)
    return remapped


def _print_gitleaks_runtime_error(result: subprocess.CompletedProcess, message: str) -> None:
    """Surface a scanner execution failure without misclassifying it as clean."""
    print(f"{RED}❌ Error: {message}{RESET}", file=sys.stderr)
    detail = (result.stderr or result.stdout or '').strip()
    if detail:
        print(detail[-1000:], file=sys.stderr)


def run_gitleaks(skill_path: Path) -> Optional[GitleaksScanResult]:
    """
    Run gitleaks scan on skill directory
    Returns: findings plus the staged content hash, or None on scanner error
    """
    skill_path = Path(skill_path).resolve()
    try:
        # Gitleaks has no per-file include manifest. Stage the exact package
        # superset so ignored .enrich/, tests/, and dist/ evidence cannot block
        # a release, while optional evals/ content is still attested.
        with tempfile.TemporaryDirectory(prefix='tinkle_skill_security_scan_') as stage_dir:
            staged_root = Path(stage_dir) / skill_path.name
            staged_root.mkdir()
            for file_path in iter_security_relevant_files(skill_path):
                relative = file_path.relative_to(skill_path)
                staged_file = staged_root / relative
                staged_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file_path, staged_file)
            staged_hash = calculate_skill_hash(staged_root)

            # Use a temporary file for cross-platform compatibility (Windows
            # does not have /dev/stdout).
            with tempfile.NamedTemporaryFile(mode='w+', suffix='.json', delete=False) as tmp_file:
                tmp_path = tmp_file.name

            try:
                result = subprocess.run(
                    ['gitleaks', 'detect', '--source', str(staged_root),
                     '--report-format', 'json', '--report-path', tmp_path, '--no-git'],
                    capture_output=True,
                    text=True,
                    timeout=60
                )

                if result.returncode != 1:
                    if result.returncode != 0:
                        _print_gitleaks_runtime_error(
                            result, f"gitleaks exited with status {result.returncode}"
                        )
                        return None

                # Default gitleaks semantics use 0 for clean and 1 for either
                # leaks or execution errors. Always parse its freshly created
                # report: rc=0 is clean only when the report is an empty list,
                # while rc=1 is a leak verdict only when findings are present.
                with open(tmp_path, 'r', encoding='utf-8') as f:
                    findings = json.load(f)
                if not isinstance(findings, list):
                    _print_gitleaks_runtime_error(
                        result, "gitleaks report is not a JSON list"
                    )
                    return None
                if result.returncode == 0:
                    if findings:
                        _print_gitleaks_runtime_error(
                            result, "gitleaks exited 0 with a nonempty findings report"
                        )
                        return None
                    return GitleaksScanResult([], staged_hash)
                if not findings:
                    _print_gitleaks_runtime_error(
                        result, "gitleaks exited 1 without a findings report"
                    )
                    return None
                return GitleaksScanResult(
                    _remap_gitleaks_paths(findings, staged_root, skill_path),
                    staged_hash,
                )

            finally:
                Path(tmp_path).unlink(missing_ok=True)

    except subprocess.TimeoutExpired:
        print(f"{RED}❌ Error: gitleaks scan timed out{RESET}", file=sys.stderr)
        return None
    except json.JSONDecodeError:
        print(f"{RED}❌ Error: Could not parse gitleaks output{RESET}", file=sys.stderr)
        return None
    except Exception as e:
        print(f"{RED}❌ Error running gitleaks: {e}{RESET}", file=sys.stderr)
        return None


def scan_file_patterns(
    file_path: Path, patterns: List[Dict], skill_path: Path
) -> List[SecurityIssue]:
    """
    Scan a single file using regex patterns
    Used for verbose mode educational review
    """
    issues = []

    try:
        raw_content = file_path.read_bytes()
        if b'\0' in raw_content:
            return []
        content = raw_content.decode('utf-8')
        lines = content.split('\n')

        for line_num, line in enumerate(lines, 1):
            for pattern_def in patterns:
                for regex in pattern_def["patterns"]:
                    matches = re.finditer(regex, line, re.IGNORECASE)
                    for match in matches:
                        matched_text = match.group(0)

                        # Check exceptions
                        if "exceptions" in pattern_def:
                            if any(exc in matched_text for exc in pattern_def["exceptions"]):
                                continue

                        issues.append(SecurityIssue(
                            severity=pattern_def["severity"],
                            category=pattern_def["category"],
                            file_path=str(file_path.relative_to(skill_path)),
                            line_number=line_num,
                            pattern_name=pattern_def["name"],
                            message=pattern_def["message"],
                            matched_text=matched_text[:80],
                            recommendation=pattern_def["recommendation"],
                        ))

    except (UnicodeDecodeError, IOError):
        pass

    return issues


def scan_skill_patterns(skill_path: Path) -> tuple[List[SecurityIssue], Dict[str, int]]:
    """
    Scan all files in skill directory using regex patterns
    Returns: (issues list, severity stats dict)
    """
    skill_path = Path(skill_path).resolve()
    patterns = get_pattern_rules()
    all_issues = []
    stats = {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0}

    for u_issue in scan_dangerous_unicode(skill_path):
        all_issues.append(u_issue)
        stats[u_issue.severity] += 1

    for file_path in iter_security_relevant_files(skill_path):
        issues = scan_file_patterns(file_path, patterns, skill_path)
        for issue in issues:
            all_issues.append(issue)
            stats[issue.severity] += 1

    return all_issues, stats


def categorize_gitleaks_severity(rule_id: str) -> str:
    """Categorize gitleaks finding severity"""
    critical_patterns = ['api', 'key', 'token', 'password', 'secret', 'credential']
    if any(pattern in rule_id.lower() for pattern in critical_patterns):
        return "CRITICAL"
    return "HIGH"


# ============================================================================
# REPORTING LAYER - How to present findings
# ============================================================================

def print_simple_report(
    gitleaks_findings: List[Dict],
    skill_name: str,
    unicode_issues: Optional[List[SecurityIssue]] = None,
) -> int:
    """
    Simple report for packaging workflow (exit code matters)
    Returns: Exit code (0=clean, 2=critical, 1=high)
    """
    unicode_issues = unicode_issues or []
    if not gitleaks_findings and not unicode_issues:
        print(f"{GREEN}✅ Security scan passed: No secrets or dangerous Unicode detected{RESET}")
        print(f"{YELLOW}⚠  Keyword-based gate only. It does NOT catch real project/person")
        print(f"   nicknames, CJK names (gitleaks ignores CJK), or verbatim transcript lines —")
        print(f"   none have a secret signature. Before publishing to a PUBLIC repo you MUST")
        print(f"   read the skill yourself; a green scan is not a clean bill of health.")
        print(f"   See references/skillAuthoring.md{RESET}")
        return 0

    gitleaks_critical = sum(
        1
        for f in gitleaks_findings
        if categorize_gitleaks_severity(f.get("RuleID", "")) == "CRITICAL"
    )
    critical_count = gitleaks_critical + len(unicode_issues)
    total_count = len(gitleaks_findings) + len(unicode_issues)

    print(f"\n{RED}❌ Security scan FAILED: {total_count} issue(s) found{RESET}")
    print(f"   {RED}Critical: {critical_count}{RESET}")
    print(f"   {YELLOW}High: {len(gitleaks_findings) - gitleaks_critical}{RESET}\n")

    print(f"{RED}BLOCKING ISSUES:{RESET}")
    shown = 0
    for issue in unicode_issues:
        if shown >= 5:
            break
        print(
            f"  • {issue.file_path}:{issue.line_number}:{issue.column_number} - "
            f"{issue.pattern_name} ({issue.matched_text})"
        )
        shown += 1
    for finding in gitleaks_findings:
        if shown >= 5:
            break
        file_path = finding.get("File", "unknown")
        line = finding.get("StartLine", "?")
        rule_id = finding.get("RuleID", "unknown")
        print(f"  • {file_path}:{line} - {rule_id}")
        shown += 1

    if total_count > 5:
        print(f"  ... and {total_count - 5} more\n")

    print(f"{RED}REQUIRED ACTIONS:{RESET}")
    print("  1. Remove all hardcoded secrets and dangerous invisible Unicode controls/tags")
    print("  2. Use environment variables: os.environ.get('KEY_NAME')")
    print("  3. Re-run scan after fixes\n")

    return 2 if critical_count > 0 else 1


def print_verbose_report(
    gitleaks_findings: List[Dict],
    pattern_issues: List[SecurityIssue],
    pattern_stats: Dict[str, int],
    skill_name: str,
    unicode_issues: Optional[List[SecurityIssue]] = None,
) -> int:
    """
    Detailed educational report with explanations
    Returns: Exit code (0=clean, 2=critical, 1=high)
    """
    unicode_issues = unicode_issues or []
    print(f"\n{'=' * 80}")
    print(f"🔒 Security Review Report: {skill_name}")
    print(f"{'=' * 80}\n")

    # Section 1: Gitleaks findings (secrets)
    if gitleaks_findings:
        critical_count = sum(1 for f in gitleaks_findings
                            if categorize_gitleaks_severity(f.get('RuleID', '')) == 'CRITICAL')

        print(f"📊 Secret Detection (via gitleaks):")
        print(f"  {RED}🔴 CRITICAL: {critical_count}{RESET} (API keys, passwords, tokens)")
        print(f"  {YELLOW}🟠 HIGH: {len(gitleaks_findings) - critical_count}{RESET} (Other secrets)")
        print(f"  Total: {len(gitleaks_findings)}\n")

        for finding in gitleaks_findings:
            severity = categorize_gitleaks_severity(finding.get('RuleID', ''))
            color = RED if severity == "CRITICAL" else YELLOW
            file_path = finding.get('File', 'unknown')
            line = finding.get('StartLine', '?')
            rule_id = finding.get('RuleID', 'unknown')
            description = finding.get('Description', 'No description')

            print(f"{color}[{severity}]{RESET} {file_path}:{line}")
            print(f"  Rule: {rule_id}")
            print(f"  {description}\n")
    else:
        print(f"{GREEN}✅ Secret Detection: Clean{RESET}\n")

    # Section 1b: Trojan-Source Bidi & Unicode Tag findings
    if unicode_issues:
        print("📊 Invisible Unicode & Trojan-Source Detection:")
        print(f"  {RED}🔴 CRITICAL: {len(unicode_issues)}{RESET}\n")
        for issue in unicode_issues[:10]:
            print(f"{RED}[CRITICAL]{RESET} {issue.file_path}:{issue.line_number}:{issue.column_number}")
            print(f"  Issue: {issue.pattern_name} ({issue.matched_text})")
            print(f"  {issue.message}")
            print(f"  Fix: {issue.recommendation}\n")
        if len(unicode_issues) > 10:
            print(f"  ... and {len(unicode_issues) - 10} more CRITICAL Unicode issues\n")
    else:
        print(f"{GREEN}✅ Unicode Safety: Clean{RESET}\n")

    # Section 2: Pattern-based findings
    if pattern_issues:
        print(f"📊 Code Quality & Security Patterns:")
        print(f"  {YELLOW}🟠 HIGH: {pattern_stats['HIGH']}{RESET}")
        print(f"  🟡 MEDIUM: {pattern_stats['MEDIUM']}")
        print(f"  Total: {sum(pattern_stats.values())}\n")

        for severity in ["HIGH", "MEDIUM"]:
            severity_issues = [i for i in pattern_issues if i.severity == severity]
            if severity_issues:
                color = YELLOW if severity == "HIGH" else RESET
                print(f"{color}{severity} Issues ({len(severity_issues)}):{RESET}")
                print("─" * 80)
                for issue in severity_issues[:10]:  # Limit to 10 per severity
                    print(f"\n{color}[{issue.severity}]{RESET} {issue.file_path}:{issue.line_number}")
                    print(f"  Issue: {issue.pattern_name}")
                    print(f"  {issue.message}")
                    print(f"  Matched: {issue.matched_text}")
                    print(f"  Fix: {issue.recommendation}")
                if len(severity_issues) > 10:
                    print(f"\n  ... and {len(severity_issues) - 10} more {severity} issues")
                print()
    else:
        print(f"{GREEN}✅ Code Patterns: Clean{RESET}\n")

    # Summary
    print(f"{'=' * 80}")
    has_critical = bool(unicode_issues) or any(
        categorize_gitleaks_severity(f.get('RuleID', '')) == 'CRITICAL'
        for f in gitleaks_findings
    )
    has_high = len(gitleaks_findings) > 0 or pattern_stats['HIGH'] > 0

    if has_critical:
        print(f"{RED}🔴 CRITICAL issues MUST be fixed before distribution{RESET}")
        exit_code = 2
    elif has_high:
        print(f"{YELLOW}🟠 HIGH issues SHOULD be fixed before distribution{RESET}")
        exit_code = 1
    else:
        print(f"{GREEN}✅ No critical security issues found!{RESET}")
        exit_code = 0

    print(f"{'=' * 80}\n")
    return exit_code


# ============================================================================
# ACTION LAYER - What to do with results
# ============================================================================

def calculate_skill_hash(skill_path: Path) -> str:
    """
    Calculate deterministic hash of all security-relevant files in skill
    Returns: SHA256 hex digest of combined file contents

    Implementation:
    - Scans same file types as security scanner (code_extensions)
    - Sorts files deterministically by path
    - Hashes concatenated content (path + content for each file)
    - Ignores .security-scan-passed itself and hidden files
    """
    skill_path = Path(skill_path).resolve()
    hasher = hashlib.sha256()

    # Hash every file that could ship. Pattern scanners intentionally focus on
    # text, but the attestation must also bind templates, HTML, binary assets,
    # and extensionless files. include_evals=True binds the superset accepted
    # by the optional packaging flag.
    files_to_hash = list(iter_security_relevant_files(skill_path))

    # Sort for deterministic order
    files_to_hash.sort()

    # Hash each file (path + content)
    for file_path in files_to_hash:
        try:
            # Include relative path in hash for file rename detection
            rel_path = file_path.relative_to(skill_path)
            hasher.update(str(rel_path).encode('utf-8'))
            hasher.update(b'\0')  # Null separator

            # Include file content
            content = file_path.read_bytes()
            hasher.update(content)
            hasher.update(b'\0')  # Null separator
        except (IOError, UnicodeDecodeError):
            # Skip files that can't be read
            pass

    return hasher.hexdigest()


def _create_security_marker(
    skill_path: Path, scan_result: GitleaksScanResult
) -> None:
    """
    Create marker file indicating security scan passed
    Includes content-based hash for validation
    """
    if scan_result.findings:
        raise ValueError("cannot create a clean marker for a scan with findings")
    if calculate_skill_hash(skill_path) != scan_result.content_hash:
        raise ValueError("cannot create marker: source differs from scanned snapshot")

    marker_file = skill_path / ".security-scan-passed"
    # Atomic write (methodology §4.5): package_skill reads this marker concurrently.
    marker_tmp = marker_file.with_name(marker_file.name + ".tmp")
    marker_tmp.write_text(
        f"Security scan passed\n"
        f"Scanned at: {datetime.now(timezone.utc).isoformat()}\n"
        f"Tool: gitleaks + pattern-based validation\n"
        f"Content hash: {scan_result.content_hash}\n"
    )
    os.replace(marker_tmp, marker_file)
    print(f"{GREEN}✓ Security marker created: {marker_file.name}{RESET}")


# ============================================================================
# MAIN ORCHESTRATION
# ============================================================================

def main():
    parser = argparse.ArgumentParser(
        description="Security scanner for Claude Code skills",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  python3 -IB "<skill-craft-path>/scripts/security_scan.py" "<absolute-skill-dir>"  # Quick scan
  python3 -IB "<skill-craft-path>/scripts/security_scan.py" "<absolute-skill-dir>" --verbose  # Detailed review

Exit codes:
  0 - Clean (no issues)
  1 - High severity issues found
  2 - Critical issues found (MUST fix)
  3 - gitleaks not installed
  4 - Scan error
        """
    )
    parser.add_argument("skill_dir", help="Path to skill directory")
    parser.add_argument("--verbose", "-v", action="store_true",
                       help="Show detailed educational review with pattern-based checks")

    args = parser.parse_args()

    # Validate skill directory
    skill_path = Path(args.skill_dir).resolve()
    if not skill_path.exists():
        print(f"{RED}❌ Error: Skill directory not found: {skill_path}{RESET}")
        sys.exit(1)
    if not skill_path.is_dir():
        print(f"{RED}❌ Error: Path is not a directory: {skill_path}{RESET}")
        sys.exit(1)

    # Check Trojan-Source Bidi & Unicode Tag smuggling (always blocking, stdlib-only)
    unicode_issues = scan_dangerous_unicode(skill_path)

    # Check gitleaks availability
    if not check_gitleaks_installed():
        if unicode_issues:
            if args.verbose:
                print_verbose_report([], [], {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0}, skill_path.name, unicode_issues)
            else:
                print_simple_report([], skill_path.name, unicode_issues)
            sys.exit(2)
        print_gitleaks_installation()
        sys.exit(3)

    # Run gitleaks scan (always)
    print(f"🔍 Scanning: {skill_path.name}")
    print(f"   Tool: gitleaks (industry standard)")
    print(f"   Mode: {'verbose (educational)' if args.verbose else 'simple (packaging gate)'}")
    gitleaks_result = run_gitleaks(skill_path)

    if gitleaks_result is None:
        sys.exit(4)
    gitleaks_findings = gitleaks_result.findings

    # Run pattern-based scan (only in verbose mode)
    pattern_issues = []
    pattern_stats = {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0}
    if args.verbose:
        print(f"   Running pattern-based checks...")
        raw_pattern_issues, _ = scan_skill_patterns(skill_path)
        pattern_issues = [i for i in raw_pattern_issues if i.category != "unicode"]
        for i in pattern_issues:
            pattern_stats[i.severity] += 1

    # Generate report
    if args.verbose:
        exit_code = print_verbose_report(
            gitleaks_findings,
            pattern_issues,
            pattern_stats,
            skill_path.name,
            unicode_issues,
        )
    else:
        exit_code = print_simple_report(gitleaks_findings, skill_path.name, unicode_issues)

    # Create marker file on clean scan
    if exit_code == 0:
        if calculate_skill_hash(skill_path) != gitleaks_result.content_hash:
            print(
                f"{RED}❌ Error: skill content changed during the security scan; rerun it{RESET}",
                file=sys.stderr,
            )
            sys.exit(4)
        _create_security_marker(skill_path, gitleaks_result)

    sys.exit(exit_code)


if __name__ == "__main__":
    main()

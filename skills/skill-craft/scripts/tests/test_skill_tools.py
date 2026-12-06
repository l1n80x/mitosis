import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
SKILL_ROOT = SCRIPTS_DIR.parent
REPO_ROOT = SKILL_ROOT.parents[1]


def run_script(script_name: str, *args: str, cwd: str = '/tmp') -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-IB', str(SCRIPTS_DIR / script_name), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
    )


class SkillToolsContractTests(unittest.TestCase):
    def test_creator_quick_validate_passes_valid_skill(self) -> None:
        res = run_script('creator.py', 'quick_validate', str(REPO_ROOT / 'skills' / 'git-master'))
        self.assertEqual(res.returncode, 0, msg=res.stderr or res.stdout)
        self.assertIn('Skill is valid', res.stdout)

    def test_creator_rejects_missing_description(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / 'bad-skill'
            bad.mkdir()
            (bad / 'SKILL.md').write_text('---\nname: bad-skill\n---\n', encoding='utf-8')
            res = run_script('creator.py', 'quick_validate', str(bad))
            self.assertNotEqual(res.returncode, 0)

    def test_review_skill_outputs_structured_json(self) -> None:
        res = run_script('review_skill.py', str(REPO_ROOT / 'skills' / 'git-master'), '--json')
        self.assertIn(res.returncode, (0, 1, 2), msg=res.stderr)
        payload = json.loads(res.stdout)
        self.assertEqual(payload['skill'], 'git-master')
        self.assertIn('issues', payload)
        self.assertIn('summary', payload)

    def test_quality_review_inventory_reads_mitosis_skills_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            inv_path = Path(tmp) / 'inventory.json'
            res = run_script(
                'quality_review.py',
                'inventory',
                str(REPO_ROOT / 'skills'),
                '--output',
                str(inv_path),
            )
            self.assertEqual(res.returncode, 0, msg=res.stderr or res.stdout)
            inv = json.loads(inv_path.read_text(encoding='utf-8'))
            self.assertGreaterEqual(len(inv.get('skills', [])), 20)

    def test_audit_skill_regression_snapshot_and_compare(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            skill_dir = Path(tmp) / 'sample'
            snap = Path(tmp) / 'snap'
            out_json = Path(tmp) / 'review.json'
            (skill_dir / 'references').mkdir(parents=True)
            (skill_dir / 'SKILL.md').write_text(
                '---\nname: sample\ndescription: Performs X when Y.\n---\nSee [guide](references/guide.md).\n',
                encoding='utf-8')
            (skill_dir / 'references' / 'guide.md').write_text('# Guide\nImportant rule.\n', encoding='utf-8')
            s_res = run_script('audit_skill_regression.py', 'snapshot', '--source', str(skill_dir), '--output', str(snap))
            self.assertEqual(s_res.returncode, 0, msg=s_res.stderr or s_res.stdout)
            # Mutate skill_dir to drop the reference and compare against the pre-edit snapshot
            (skill_dir / 'references' / 'guide.md').unlink()
            (skill_dir / 'SKILL.md').write_text(
                '---\nname: sample\ndescription: Performs X when Y.\n---\nMinimal text.\n',
                encoding='utf-8')
            c_res = run_script(
                'audit_skill_regression.py', 'compare',
                '--before', str(snap), '--after', str(skill_dir),
                '--output', str(out_json), '--baseline-origin', 'pre-edit-snapshot',
            )
            self.assertEqual(c_res.returncode, 1, msg=c_res.stderr or c_res.stdout)
            report = json.loads(out_json.read_text(encoding='utf-8'))
            self.assertTrue(len(report.get('candidates', report.get('items', []))) > 0)

    def test_selftest_validators_pass_isolated(self) -> None:
        res = run_script('selftest_validators.py')
        self.assertEqual(res.returncode, 0, msg=res.stderr or res.stdout)

    def test_security_scan_flags_bidi_and_unicode_tags_while_allowing_emoji_zwj_and_bom(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            clean_skill = Path(tmp) / 'clean-unicode-skill'
            clean_skill.mkdir()
            bom = chr(0xFEFF)
            vs16 = chr(0xFE0F)
            zwj = chr(0x200D)
            (clean_skill / 'SKILL.md').write_text(
                f'{bom}---\nname: clean-unicode-skill\ndescription: Use when testing safe emoji {chr(0x26A0)}{vs16} and ZWJ {chr(0x1F468)}{zwj}{chr(0x1F4BB)}.\n---\n\n# Clean\n',
                encoding='utf-8',
            )
            clean_res = run_script('security_scan.py', str(clean_skill))
            self.assertIn(clean_res.returncode, (0, 3), msg=clean_res.stderr or clean_res.stdout)
            if clean_res.returncode == 0:
                self.assertTrue((clean_skill / '.security-scan-passed').is_file())

            bad_skill = Path(tmp) / 'trojan-unicode-skill'
            (bad_skill / 'references').mkdir(parents=True)
            (bad_skill / 'SKILL.md').write_text(
                '---\nname: trojan-unicode-skill\ndescription: Use when testing Trojan-Source detection.\n---\n\nSee [guide](references/guide.md).\n',
                encoding='utf-8',
            )
            rlo = chr(0x202E)
            tag_a = chr(0xE0041)
            filler = chr(0x3164)
            inv_math = chr(0x2062)
            (bad_skill / 'references' / 'guide.md').write_text(
                f'# Guide\nSafe {rlo}bidi\nTag {tag_a} and {filler} plus {inv_math}\n',
                encoding='utf-8',
            )
            bad_res = run_script('security_scan.py', str(bad_skill))
            self.assertEqual(bad_res.returncode, 2, msg=bad_res.stderr or bad_res.stdout)
            self.assertIn('references/guide.md:2:6', bad_res.stdout)
            self.assertIn('U+202E', bad_res.stdout)
            self.assertIn('references/guide.md:3:5', bad_res.stdout)
            self.assertIn('U+E0041', bad_res.stdout)
            self.assertFalse((bad_skill / '.security-scan-passed').exists())

            verbose_res = run_script('security_scan.py', str(bad_skill), '--verbose')
            self.assertEqual(verbose_res.returncode, 2, msg=verbose_res.stderr or verbose_res.stdout)
            self.assertIn('references/guide.md:2:6', verbose_res.stdout)
            self.assertIn('U+3164', verbose_res.stdout)
            self.assertIn('U+2062', verbose_res.stdout)

    def test_codex_projection_host_compatibility_across_review_and_audit_scripts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # 1. Canonical Claude skill in `skills/` with `${CLAUDE_PLUGIN_ROOT}` and `argument-hint`
            #    MUST NOT fail default `review_skill.py`, ONLY `--target-host codex` or `.agents/skills/`.
            canonical = root / 'skills' / 'demo-skill'
            canonical.mkdir(parents=True)
            (canonical / 'SKILL.md').write_text(
                '---\n'
                'name: demo-skill\n'
                'description: Use when testing canonical Claude plugin commands and host compatibility.\n'
                'argument-hint: "<target>"\n'
                '---\n\n'
                '# Demo Skill\n\n'
                '```bash\n'
                'python3 "${CLAUDE_PLUGIN_ROOT}/scripts/run.py" "$1" $ARGUMENTS\n'
                '```\n',
                encoding='utf-8',
            )
            default_rev = run_script('review_skill.py', str(canonical), '--json')
            self.assertIn(default_rev.returncode, (0, 1), msg=default_rev.stdout + default_rev.stderr)
            default_payload = json.loads(default_rev.stdout)
            self.assertFalse(
                any(i['category'] == 'host-compat' for i in default_payload['issues']),
                msg=default_rev.stdout,
            )

            codex_rev = run_script('review_skill.py', str(canonical), '--target-host', 'codex', '--json')
            self.assertEqual(codex_rev.returncode, 2, msg=codex_rev.stdout + codex_rev.stderr)
            codex_payload = json.loads(codex_rev.stdout)
            compat_msgs = [i['message'] for i in codex_payload['issues'] if i['category'] == 'host-compat']
            self.assertTrue(any('argument-hint' in m for m in compat_msgs), msg=compat_msgs)
            self.assertTrue(any('${CLAUDE_PLUGIN_ROOT}' in m for m in compat_msgs), msg=compat_msgs)
            self.assertTrue(any('$ARGUMENTS' in m for m in compat_msgs), msg=compat_msgs)
            self.assertFalse(any('$1' in m for m in compat_msgs), msg=compat_msgs)

            # 2. `.agents/skills/` projection honoring `${VAR:-fallback}`, +/-5 line prose fallback,
            #    `settings.json`/`hooks.json` heredocs, POSIX `$1`, and `### Anti-Pattern` sections passes!
            proj_ok = root / 'proj-ok'
            agents_ok = proj_ok / '.agents' / 'skills' / 'portable-skill'
            claude_ok = proj_ok / '.claude' / 'skills' / 'portable-skill'
            agents_ok.mkdir(parents=True)
            claude_ok.mkdir(parents=True)
            portable_md = (
                '---\n'
                'name: portable-skill\n'
                'description: Use when verifying portable Codex skill fences and guard exemptions.\n'
                '---\n\n'
                '# Portable Skill\n\n'
                '```bash\n'
                'ROOT="${CLAUDE_PLUGIN_ROOT:-$(pwd)}"\n'
                'bash "$ROOT/run.sh" "$1"\n'
                'cat <<\'EOF\' > ~/.claude/settings.json\n'
                '{"command": "node ${CLAUDE_PLUGIN_ROOT}/hooks/run.js"}\n'
                'EOF\n'
                '```\n\n'
                'In Codex (`.agents/skills`), replace `${CLAUDE_PROJECT_DIR}` with `$(pwd)`:\n\n'
                '```bash\n'
                'cd "${CLAUDE_PROJECT_DIR}"\n'
                '```\n\n'
                '### Anti-Pattern (Wrong)\n\n'
                '```bash\n'
                'echo "${CLAUDE_SESSION_ID}" "${CLAUDE_SKILL_DIR}" $ARGUMENTS\n'
                '```\n'
            )
            (agents_ok / 'SKILL.md').write_text(portable_md, encoding='utf-8')
            (claude_ok / 'SKILL.md').write_text(portable_md, encoding='utf-8')

            ok_proj_res = run_script('audit_project_skill_roots.py', str(proj_ok), '--json')
            self.assertEqual(ok_proj_res.returncode, 0, msg=ok_proj_res.stdout + ok_proj_res.stderr)
            self.assertEqual(json.loads(ok_proj_res.stdout)['result'], 'clean')

            ok_rev_res = run_script('review_skill.py', str(agents_ok), '--json')
            self.assertIn(ok_rev_res.returncode, (0, 1), msg=ok_rev_res.stdout)
            self.assertFalse(
                any(i['category'] == 'host-compat' for i in json.loads(ok_rev_res.stdout)['issues'])
            )

            # 3. `.agents/skills/` projection with unguarded Claude substitutions fails both
            #    `audit_project_skill_roots.py` and `audit_codex_skill_surface.py`.
            proj_bad = root / 'proj-bad'
            agents_bad = proj_bad / '.agents' / 'skills' / 'broken-proj'
            agents_bad.mkdir(parents=True)
            (agents_bad / 'SKILL.md').write_text(
                '---\n'
                'name: broken-proj\n'
                'description: Use when testing unguarded Claude variables in Codex projections.\n'
                'disable-model-invocation: true\n'
                '---\n\n'
                '# Broken Projection\n\n'
                '```sh\n'
                'cd "${CLAUDE_PROJECT_DIR}"\n'
                'node "${CLAUDE_SKILL_DIR}/run.js" "${CLAUDE_SESSION_ID}" $ARGUMENTS\n'
                '```\n',
                encoding='utf-8',
            )
            bad_proj_res = run_script('audit_project_skill_roots.py', str(proj_bad), '--json')
            self.assertEqual(bad_proj_res.returncode, 2, msg=bad_proj_res.stdout + bad_proj_res.stderr)
            bad_proj_report = json.loads(bad_proj_res.stdout)
            self.assertEqual(bad_proj_report['result'], 'invalid')
            err_blob = json.dumps(bad_proj_report['errors'])
            self.assertIn('disable-model-invocation', err_blob)
            self.assertIn('${CLAUDE_PROJECT_DIR}', err_blob)
            self.assertIn('${CLAUDE_SKILL_DIR}', err_blob)
            self.assertIn('${CLAUDE_SESSION_ID}', err_blob)
            self.assertIn('$ARGUMENTS', err_blob)

            # Test `audit_codex_skill_surface.py` with saved prompt-json + skills-json fixtures
            prompt_json = root / 'prompt.json'
            skills_json = root / 'skills.json'
            skill_md_path = (agents_bad / 'SKILL.md').resolve()
            prompt_text = (
                '## Skills\n'
                '### Skill roots\n'
                f'- `agents` = `{(proj_bad / ".agents" / "skills").resolve()}`\n'
                '### Available skills\n'
                '- broken-proj: Use when testing unguarded Claude variables in Codex projections. '
                '(file: agents/broken-proj/SKILL.md)\n'
            )
            prompt_json.write_text(json.dumps({'text': prompt_text}), encoding='utf-8')
            skills_json.write_text(
                json.dumps({
                    'data': [{
                        'cwd': str(proj_bad.resolve()),
                        'errors': [],
                        'skills': [{
                            'name': 'broken-proj',
                            'description': 'Use when testing unguarded Claude variables in Codex projections.',
                            'path': str(skill_md_path),
                            'enabled': True,
                            'scope': 'repo',
                        }],
                    }],
                }),
                encoding='utf-8',
            )
            config_toml = root / 'empty-config.toml'
            config_toml.write_text('[skills]\nconfig = []\n', encoding='utf-8')
            surface_res = run_script(
                'audit_codex_skill_surface.py',
                '--cwd', str(proj_bad.resolve()),
                '--agents-root', str((proj_bad / '.agents' / 'skills').resolve()),
                '--config', str(config_toml),
                '--prompt-json', str(prompt_json),
                '--skills-json', str(skills_json),
                '--json',
            )
            self.assertEqual(surface_res.returncode, 1, msg=surface_res.stdout + surface_res.stderr)
            surface_report = json.loads(surface_res.stdout)
            self.assertEqual(surface_report['status'], 'pressure')
            incompat = surface_report['findings']['host_incompatible_skills']
            self.assertEqual(len(incompat), 1)
            self.assertEqual(incompat[0]['name'], 'broken-proj')


    def test_codex_host_compat_parser_edge_cases(self) -> None:
        import sys
        if str(SCRIPTS_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPTS_DIR))
        from utils import check_codex_host_compatibility
        from security_scan import scan_skill_patterns

        # 1. Tilde fence ~~~bash with unguarded token -> flagged
        tilde_doc = (
            '---\nname: tilde\ndescription: Tilde fence check.\n---\n\n'
            '~~~bash\necho "${CLAUDE_PLUGIN_ROOT}/run.sh"\n~~~\n'
        )
        self.assertTrue(any('${CLAUDE_PLUGIN_ROOT}' in m for m in check_codex_host_compatibility(tilde_doc)))

        # 2. ### Anti-Pattern followed by ### Recommended Portable Pattern with unguarded token -> flagged
        heading_doc = (
            '---\nname: heading\ndescription: Heading reset check.\n---\n\n'
            '### Anti-Pattern (Wrong)\n\n```bash\necho "${CLAUDE_PLUGIN_ROOT}"\n```\n\n'
            '### Recommended Pattern (Right)\n\n```bash\necho "${CLAUDE_SKILL_DIR}/x.sh"\n```\n'
        )
        h_msgs = check_codex_host_compatibility(heading_doc)
        self.assertFalse(any('${CLAUDE_PLUGIN_ROOT}' in m for m in h_msgs), msg=h_msgs)
        self.assertTrue(any('${CLAUDE_SKILL_DIR}' in m for m in h_msgs), msg=h_msgs)

        # 3. Generic "replace" or "portable" prose without variable/host fallback cue -> flagged
        generic_doc = (
            '---\nname: generic\ndescription: Generic prose check.\n---\n\n'
            'This script will replace stale rows in a portable JSON report:\n\n'
            '```bash\npython3 "${CLAUDE_PLUGIN_ROOT}/clean.py"\n```\n'
        )
        self.assertTrue(any('${CLAUDE_PLUGIN_ROOT}' in m for m in check_codex_host_compatibility(generic_doc)))

        # 4. Escaped \${CLAUDE_PLUGIN_ROOT} and <<-'END-JSON' > hooks.json -> allowed
        escaped_doc = (
            '---\nname: escaped\ndescription: Escaped and hyphenated heredoc check.\n---\n\n'
            '```bash\n'
            r'printf "%s\n" "\${CLAUDE_PLUGIN_ROOT}"' + '\n'
            "cat <<-'END-JSON' > hooks.json\n"
            '{"cmd": "${CLAUDE_PLUGIN_ROOT}/hooks/run.js"}\n'
            'END-JSON\n'
            '```\n'
        )
        self.assertEqual(check_codex_host_compatibility(escaped_doc), [])

        # 5. scan_skill_patterns library caller includes dangerous Unicode issues directly
        with tempfile.TemporaryDirectory() as tmp:
            sk = Path(tmp) / 'u-skill'
            sk.mkdir()
            (sk / 'SKILL.md').write_text(
                f'---\nname: u-skill\ndescription: Test.\n---\nBidirectional {chr(0x202E)} trap\n',
                encoding='utf-8',
            )
            p_issues, p_stats = scan_skill_patterns(sk)
            self.assertGreaterEqual(p_stats['CRITICAL'], 1)
            self.assertTrue(any(i.category == 'unicode' for i in p_issues))


    def test_local_sources_runs_without_pyyaml(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / 'owned-repo'
            (repo / 'skills' / 'alpha-skill').mkdir(parents=True)
            (repo / 'skills' / 'alpha-skill' / 'SKILL.md').write_text(
                '---\n'
                'name: alpha-skill\n'
                'description: >-\n'
                '  Searches offline skill catalogs cleanly without PyYAML.\n'
                '  Use when testing zero-dependency frontmatter parsing.\n'
                '---\n\n# Alpha\n',
                encoding='utf-8',
            )
            subprocess.run(['git', 'init', '-b', 'main', str(repo)], check=True, capture_output=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.email', 'test@example.com'], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.name', 'Test User'], check=True)
            subprocess.run(['git', '-C', str(repo), 'add', '.'], check=True)
            subprocess.run(['git', '-C', str(repo), 'commit', '-m', 'init'], check=True, capture_output=True)

            cfg = root / 'sources.json'
            cache = root / 'cache'
            # Block `import yaml` inside the child interpreter to prove zero PyYAML dependency.
            code = (
                "import sys; sys.modules['yaml'] = None; "
                f"sys.path.insert(0, {str(SCRIPTS_DIR)!r}); "
                "import local_sources; "
                f"sys.argv = ['local_sources.py', '--config', {str(cfg)!r}, '--cache', {str(cache)!r}, "
                f"'register', '--id', 'local-owned', '--path', {str(repo)!r}, '--tier', 'owned', "
                "'--ref', 'HEAD', '--skill-root', 'skills']; "
                "assert local_sources.main() == 0; "
                f"sys.argv = ['local_sources.py', '--config', {str(cfg)!r}, '--cache', {str(cache)!r}, "
                "'search', 'frontmatter']; "
                "raise SystemExit(local_sources.main())"
            )
            res = subprocess.run(
                [sys.executable, '-IB', '-c', code],
                cwd='/tmp',
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, msg=res.stderr or res.stdout)
            lines = [ln for ln in res.stdout.strip().splitlines() if ln.strip()]
            # Output has two JSON objects printed sequentially; decode the second (search report)
            decoder = json.JSONDecoder()
            _, idx = decoder.raw_decode(res.stdout)
            search_payload, _ = decoder.raw_decode(res.stdout[idx:].lstrip())
            self.assertEqual(search_payload['status'], 'complete')
            self.assertEqual(search_payload['matched_count'], 1)
            self.assertEqual(search_payload['candidates'][0]['name'], 'alpha-skill')

    def test_quick_validate_exempts_40_hex_sha_and_accepts_agent_linked_references(self) -> None:
        if str(SCRIPTS_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPTS_DIR))
        from quick_validate import find_personal_identifiers, find_unreachable_references

        sha = '149d7b21f4067765b82e67029730b42d228ef4b4'
        mixed_secret = 'ghpAbCdEfGhIjKlMnOpQrStUvWxYz0123456789'
        md_text = (
            f'Adapted from upstream commit {sha}.\n'
            f'Leaked credential: {mixed_secret}\n'
        )
        issues = find_personal_identifiers(md_text)
        flagged_values = [val for _ln, val, _cat in issues]
        self.assertNotIn(sha, flagged_values)
        self.assertIn(mixed_secret, flagged_values)

        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp) / 'bundle'
            skill_dir = bundle / 'skills' / 'spec-skill'
            agents_dir = bundle / 'agents'
            (skill_dir / 'references').mkdir(parents=True)
            agents_dir.mkdir(parents=True)

            skill_body = (
                '---\nname: spec-skill\ndescription: Use when checking spec alignment.\n---\n\n'
                'Read [domainNotes](references/domainNotes.md).\n'
            )
            (skill_dir / 'SKILL.md').write_text(skill_body, encoding='utf-8')
            (skill_dir / 'references' / 'domainNotes.md').write_text('# Domain\n', encoding='utf-8')
            (skill_dir / 'references' / 'subagentOnly.md').write_text(
                '# Subagent Only\nAlso see [chained](references/chainedRef.md).\n',
                encoding='utf-8',
            )
            (skill_dir / 'references' / 'chainedRef.md').write_text('# Chained\n', encoding='utf-8')
            (skill_dir / 'references' / 'trulyDead.md').write_text('# Dead\n', encoding='utf-8')

            (agents_dir / 'checker.md').write_text(
                '---\nname: checker\ndescription: Checks clauses.\ntools: ["Read"]\n---\n'
                'Follow [format](../skills/spec-skill/references/subagentOnly.md).\n',
                encoding='utf-8',
            )

            unreachable = find_unreachable_references(skill_dir, skill_body)
            self.assertEqual(unreachable, ['references/trulyDead.md'])

    def test_review_skill_recognizes_companion_docs_and_skips_library_shebang_noise(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            skill_dir = Path(tmp) / 'companion-skill'
            (skill_dir / 'scripts' / 'tests').mkdir(parents=True)
            (skill_dir / 'SKILL.md').write_text(
                '---\nname: companion-skill\ndescription: Use when testing companion markdown and script checks.\n---\n\n'
                'See [FORMAT.md](FORMAT.md).\n',
                encoding='utf-8',
            )
            (skill_dir / 'FORMAT.md').write_text('# Companion Format\n', encoding='utf-8')
            (skill_dir / 'scripts' / '__init__.py').write_text('', encoding='utf-8')
            (skill_dir / 'scripts' / 'helper_lib.py').write_text('def add(a, b):\n    return a + b\n', encoding='utf-8')
            (skill_dir / 'scripts' / 'tests' / 'test_helper.py').write_text(
                'import unittest\nif __name__ == "__main__":\n    unittest.main()\n',
                encoding='utf-8',
            )
            (skill_dir / 'scripts' / 'cli_tool.py').write_text(
                'def main():\n    pass\n\nif __name__ == "__main__":\n    main()\n',
                encoding='utf-8',
            )
            res = run_script('review_skill.py', str(skill_dir), '--json')
            self.assertEqual(res.returncode, 0, msg=res.stdout + res.stderr)
            payload = json.loads(res.stdout)
            msgs = [i['message'] for i in payload['issues']]
            self.assertFalse(any('No references/ or scripts/' in m for m in msgs), msg=msgs)
            self.assertFalse(any('__init__.py' in m for m in msgs), msg=msgs)
            self.assertFalse(any('helper_lib.py' in m for m in msgs), msg=msgs)
            self.assertFalse(any('test_helper.py' in m for m in msgs), msg=msgs)
            self.assertTrue(any('cli_tool.py: missing shebang' in m for m in msgs), msg=msgs)


    def test_source_contract_honors_env_inventory_without_personal_home_coupling(self) -> None:
        import os as _os
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / 'owned-plugin'
            skill_dir = repo / 'skills' / 'sample-skill'
            (repo / '.claude-plugin').mkdir(parents=True)
            skill_dir.mkdir(parents=True)
            (repo / '.claude-plugin' / 'marketplace.json').write_text(
                json.dumps({
                    'name': 'demo-market',
                    'plugins': [{'name': 'demo-plugin', 'source': './', 'skills': ['./skills/sample-skill']}],
                }),
                encoding='utf-8',
            )
            (skill_dir / 'SKILL.md').write_text(
                '---\nname: sample-skill\ndescription: Sample skill. Use when testing source_contract.\n---\n',
                encoding='utf-8',
            )
            subprocess.run(['git', 'init', '-b', 'main', str(repo)], check=True, capture_output=True)

            # Without MITOSIS_SKILL_SOURCE_INVENTORY, explicit --repo passes cleanly on any machine
            clean_env = {k: v for k, v in _os.environ.items() if k != 'MITOSIS_SKILL_SOURCE_INVENTORY'}
            explicit_res = subprocess.run(
                [sys.executable, '-IB', str(SCRIPTS_DIR / 'source_contract.py'), 'audit', str(skill_dir), '--repo', str(repo)],
                env=clean_env, capture_output=True, text=True, check=False,
            )
            self.assertEqual(explicit_res.returncode, 0, msg=explicit_res.stderr or explicit_res.stdout)
            self.assertEqual(json.loads(explicit_res.stdout)['status'], 'valid')

            # With MITOSIS_SKILL_SOURCE_INVENTORY pointing at a JSON inventory, implicit repo ownership resolves cleanly
            inv_json = root / 'inventory.json'
            inv_json.write_text(
                json.dumps({
                    'schema_version': 1,
                    'marketplaces': {
                        'demo-market': {
                            'sample-skill': {'source_dir': str(skill_dir.resolve()), 'plugin_id': 'demo-plugin@demo-market'},
                        },
                    },
                }),
                encoding='utf-8',
            )
            env_with_inv = {**clean_env, 'MITOSIS_SKILL_SOURCE_INVENTORY': str(inv_json)}
            env_res = subprocess.run(
                [sys.executable, '-IB', str(SCRIPTS_DIR / 'source_contract.py'), 'audit', str(skill_dir)],
                env=env_with_inv, capture_output=True, text=True, check=False,
            )
            self.assertEqual(env_res.returncode, 0, msg=env_res.stderr or env_res.stdout)
            self.assertEqual(json.loads(env_res.stdout)['status'], 'valid')


    def test_mine_conversation_codex_rollout_cwd_window_and_vacuity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sessions_dir = root / 'sessions' / '2026' / '11' / '30'
            sessions_dir.mkdir(parents=True)

            rollout_match = sessions_dir / 'rollout-match.jsonl'
            rollout_match.write_text(
                '\n'.join([
                    json.dumps({
                        'timestamp': '2026-11-30T10:00:00Z',
                        'type': 'session_meta',
                        'payload': {'id': 's1', 'cwd': '/workspace/alpha'},
                    }),
                    json.dumps({
                        'timestamp': '2026-11-30T10:01:00Z',
                        'type': 'response_item',
                        'payload': {
                            'type': 'message',
                            'role': 'user',
                            'content': [{'type': 'input_text', 'text': 'distill statechart rule'}],
                        },
                    }),
                    json.dumps({
                        'timestamp': '2026-11-30T10:01:00Z',
                        'type': 'event_msg',
                        'payload': {'type': 'user_message', 'message': 'distill statechart rule'},
                    }),
                    json.dumps({
                        'timestamp': '2026-11-30T10:02:00Z',
                        'type': 'response_item',
                        'payload': {
                            'type': 'message',
                            'role': 'assistant',
                            'content': [{'type': 'output_text', 'text': 'pass --no-vacuous to TLC'}],
                        },
                    }),
                    json.dumps({
                        'timestamp': '2026-11-29T08:00:00Z',
                        'type': 'response_item',
                        'payload': {
                            'type': 'message',
                            'role': 'user',
                            'content': [{'type': 'input_text', 'text': 'stale pre-cutoff turn'}],
                        },
                    }),
                ]) + '\n',
                encoding='utf-8',
            )

            rollout_other = sessions_dir / 'rollout-other.jsonl'
            rollout_other.write_text(
                '\n'.join([
                    json.dumps({
                        'timestamp': '2026-11-30T10:05:00Z',
                        'type': 'session_meta',
                        'payload': {'id': 's2', 'cwd': '/workspace/beta'},
                    }),
                    json.dumps({
                        'timestamp': '2026-11-30T10:06:00Z',
                        'type': 'response_item',
                        'payload': {
                            'type': 'message',
                            'role': 'user',
                            'content': [{'type': 'input_text', 'text': 'unrelated workspace secret'}],
                        },
                    }),
                ]) + '\n',
                encoding='utf-8',
            )

            manual_jsonl = root / 'manual.jsonl'
            manual_jsonl.write_text(
                '\n'.join([
                    json.dumps({'role': 'user', 'timestamp': '2026-11-28T00:00:00Z', 'text': 'too old manual'}),
                    json.dumps({'role': 'user', 'timestamp': '2026-11-30T10:03:00Z', 'text': 'fresh manual note'}),
                ]) + '\n',
                encoding='utf-8',
            )

            manifest_path = root / 'manifest.json'
            manifest_path.write_text(
                json.dumps({
                    'target_skill': 'statechart',
                    'time_window': {'since': '2026-11-30T00:00:00Z', 'until': '2026-11-30T23:59:59Z'},
                    'sources': {
                        'codex_sessions': {
                            'roots': [str(sessions_dir)],
                            'cwd': '/workspace/alpha',
                        },
                        'manual_exports': [str(manual_jsonl)],
                    },
                }),
                encoding='utf-8',
            )
            out_dir = root / '.enrich' / 'run1'
            res = run_script('mine_conversation.py', '--manifest', str(manifest_path), '--output', str(out_dir))
            self.assertEqual(res.returncode, 0, msg=res.stderr or res.stdout)
            chunk = json.loads((out_dir / 'chunks' / 'chunk-000.json').read_text(encoding='utf-8'))
            texts = [(m['role'], m['text']) for m in chunk['messages']]
            self.assertEqual(
                texts,
                [
                    ('user', 'distill statechart rule'),
                    ('assistant', 'pass --no-vacuous to TLC'),
                    ('user', 'fresh manual note'),
                ],
            )

            empty_manifest = root / 'empty-manifest.json'
            empty_manifest.write_text(
                json.dumps({
                    'target_skill': 'statechart',
                    'time_window': {'since': '2026-12-01T00:00:00Z'},
                    'sources': {
                        'codex_sessions': {'roots': [str(sessions_dir)], 'cwd': '/workspace/alpha'},
                    },
                }),
                encoding='utf-8',
            )
            res_empty = run_script(
                'mine_conversation.py',
                '--manifest',
                str(empty_manifest),
                '--output',
                str(root / '.enrich' / 'run2'),
            )
            self.assertEqual(res_empty.returncode, 2, msg=res_empty.stderr or res_empty.stdout)

    def test_packaging_policy_v2_excludes_nested_script_tests_preserving_v0_v1(self) -> None:
        if str(SCRIPTS_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPTS_DIR))
        from packaging_policy import (
            CURRENT_INCLUSION_POLICY_VERSION,
            inclusion_policy_metadata,
            should_exclude_skill_relative,
        )

        self.assertEqual(CURRENT_INCLUSION_POLICY_VERSION, 2)
        v1 = inclusion_policy_metadata(version=1, include_tests=False)
        self.assertFalse(should_exclude_skill_relative(Path('scripts/tests/test_x.py'), policy=v1))

        v2_ship = inclusion_policy_metadata(include_tests=False)
        self.assertTrue(should_exclude_skill_relative(Path('scripts/tests/test_x.py'), policy=v2_ship))
        self.assertTrue(should_exclude_skill_relative(Path('scripts/test/cli.test.ts'), policy=v2_ship))
        self.assertFalse(should_exclude_skill_relative(Path('scripts/caseCheck.py'), policy=v2_ship))

        v2_audit = inclusion_policy_metadata(include_tests=True, include_evals=True)
        self.assertFalse(should_exclude_skill_relative(Path('scripts/tests/test_x.py'), policy=v2_audit))
        self.assertFalse(should_exclude_skill_relative(Path('scripts/test/cli.test.ts'), policy=v2_audit))

if __name__ == '__main__':
    unittest.main()

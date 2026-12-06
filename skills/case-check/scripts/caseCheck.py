#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 l1n80x
"""Compilable tabular & guard completeness verifier for agent reasoning.

Checks Parnas tabular completeness (no forgotten valid inputs), disjointness or
first-match non-shadowing (no ambiguous rule overlaps or dead/shadowed branches),
justified impossible-state exclusions, optional state-machine transition targets,
and boundary/rule witness vector generation.

Backends:
- z3: SMT-LIB 2 QF_LIA batch solver (supports cross-variable linear arithmetic
  and unbounded integers when `z3` is on PATH).
- python: zero-dependency exact elementary-interval + Cartesian partition solver
  (100% sound and complete for arbitrary Boolean combinations of enums, bools,
  and single-variable bounded integer comparisons; fails closed with exit 2 if
  cross-variable arithmetic or unbounded integers are used without `z3`).

Exit codes:
- 0: spec valid and all completeness, determinism, and reachability checks pass.
- 1: completeness, overlap, shadowing, dead-rule, vacuous-impossible, or state
     reachability defect found (with concrete counterexample witnesses).
- 2: CLI usage error, malformed JSON/schema, type/identifier error, banned
     tautology/catch-all guard, empty valid domain, or missing backend (`z3`).
"""

from __future__ import annotations

import argparse
import ast
import difflib
import itertools
import json
import re
import shutil
import subprocess
import sys
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

MAX_PYTHON_CELLS = 250_000
IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class SpecCompileError(Exception):
    """Raised on schema, syntax, type, anti-cheat, or backend-capability errors (exit 2)."""


@dataclass(frozen=True)
class ExprInfo:
    kind: str
    int_axes: frozenset[str] = frozenset()
    enum_values: tuple[str, ...] | None = None
    const_vals: frozenset[Any] | None = None
    affine_forms: frozenset[tuple[int, int]] | None = None


def _reject_unknown_keys(obj: dict[str, Any], allowed: set[str], label: str) -> None:
    extra = set(obj.keys()) - allowed
    if extra:
        raise SpecCompileError(f"{label} has unknown keys: {sorted(extra)}")


def normalize_axes(raw_axes: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw_axes, dict) or not raw_axes:
        raise SpecCompileError("'axes' must be a non-empty JSON object mapping axis names to definitions")
    axes: dict[str, dict[str, Any]] = {}
    for name, spec in raw_axes.items():
        if not isinstance(name, str) or not IDENT_RE.match(name):
            raise SpecCompileError(f"Invalid axis identifier {name!r}; use [A-Za-z_][A-Za-z0-9_]*")
        if name in ("True", "False", "None", "and", "or", "not", "in"):
            raise SpecCompileError(f"Axis name {name!r} is a reserved keyword")
        if spec == "bool":
            axes[name] = {"type": "bool"}
        elif isinstance(spec, dict) and spec.get("type") == "bool":
            _reject_unknown_keys(spec, {"type"}, f"Axis {name!r}")
            axes[name] = {"type": "bool"}
        elif isinstance(spec, list):
            axes[name] = _norm_enum(name, spec)
        elif isinstance(spec, dict) and spec.get("type") == "enum":
            _reject_unknown_keys(spec, {"type", "values"}, f"Axis {name!r}")
            axes[name] = _norm_enum(name, spec.get("values"))
        elif spec == "int":
            axes[name] = {"type": "int", "min": None, "max": None}
        elif isinstance(spec, dict) and spec.get("type") == "int":
            _reject_unknown_keys(spec, {"type", "min", "max"}, f"Axis {name!r}")
            lo = spec.get("min")
            hi = spec.get("max")
            if lo is not None and (isinstance(lo, bool) or not isinstance(lo, int)):
                raise SpecCompileError(f"Axis {name!r} 'min' must be an integer")
            if hi is not None and (isinstance(hi, bool) or not isinstance(hi, int)):
                raise SpecCompileError(f"Axis {name!r} 'max' must be an integer")
            if lo is not None and hi is not None and lo > hi:
                raise SpecCompileError(f"Axis {name!r} has min ({lo}) > max ({hi})")
            axes[name] = {"type": "int", "min": lo, "max": hi}
        else:
            raise SpecCompileError(
                f"Axis {name!r} must be 'bool', 'int', a non-empty string list (enum), "
                "or {'type': 'bool'|'enum'|'int', ...}"
            )
    return axes


def _norm_enum(name: str, values: Any) -> dict[str, Any]:
    if not isinstance(values, list) or len(values) < 1:
        raise SpecCompileError(f"Enum axis {name!r} requires a non-empty list of string literals")
    seen: set[str] = set()
    clean: list[str] = []
    for v in values:
        if not isinstance(v, str) or not v.strip():
            raise SpecCompileError(f"Enum axis {name!r} values must be non-empty strings, got {v!r}")
        if v in seen:
            raise SpecCompileError(f"Duplicate enum literal {v!r} in axis {name!r}")
        seen.add(v)
        clean.append(v)
    return {"type": "enum", "values": clean}


def parse_guard(expr_str: Any, label: str) -> ast.AST:
    if not isinstance(expr_str, str) or not expr_str.strip():
        raise SpecCompileError(f"{label} must be a non-empty boolean expression string")
    try:
        return ast.parse(expr_str, mode="eval").body
    except SyntaxError as exc:
        raise SpecCompileError(f"Syntax error in {label} ({expr_str!r}): {exc.msg}") from exc


def _bind_enum_context(
    node: ast.AST,
    enum_values: tuple[str, ...],
    node_enum_values: dict[int, tuple[str, ...]],
    axes: dict[str, dict[str, Any]],
    label: str,
) -> None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        if node.value not in enum_values:
            close = difflib.get_close_matches(node.value, list(enum_values), n=1)
            hint = f" (did you mean {close[0]!r}?)" if close else ""
            raise SpecCompileError(
                f"{label}: unknown enum literal {node.value!r}{hint}; allowed={list(enum_values)}"
            )
        node_enum_values[id(node)] = enum_values
        return
    if isinstance(node, ast.Name) and node.id in axes and axes[node.id]["type"] == "enum":
        if tuple(axes[node.id]["values"]) != enum_values:
            raise SpecCompileError(f"{label}: cannot compare enum axes with different value sets")
        node_enum_values[id(node)] = enum_values
        return
    if isinstance(node, ast.IfExp):
        _bind_enum_context(node.body, enum_values, node_enum_values, axes, label)
        _bind_enum_context(node.orelse, enum_values, node_enum_values, axes, label)
        node_enum_values[id(node)] = enum_values
        return
    raise SpecCompileError(f"{label}: expected enum expression or string literal")


def analyze_guard(
    node: ast.AST,
    axes: dict[str, dict[str, Any]],
    node_enum_values: dict[int, tuple[str, ...]],
    label: str,
) -> tuple[dict[str, set[int]], bool, set[str]]:
    """Typecheck AST, gather per-int boundary points, flag cross-var arithmetic, and list referenced axes."""
    int_points: dict[str, set[int]] = {k: set() for k, v in axes.items() if v["type"] == "int"}
    needs_linear_solver = False
    used_axes: set[str] = set()

    def check_int_pair(a: ExprInfo, b: ExprInfo) -> None:
        nonlocal needs_linear_solver
        both_axes = a.int_axes | b.int_axes
        if len(both_axes) > 1:
            needs_linear_solver = True
            return
        if len(both_axes) == 1:
            if a.affine_forms is None or b.affine_forms is None:
                needs_linear_solver = True
                return
            vname = next(iter(both_axes))
            for a1, b1 in a.affine_forms:
                for a2, b2 in b.affine_forms:
                    coeff = a1 - a2
                    rhs = b2 - b1
                    if coeff == 0:
                        continue
                    if coeff < 0:
                        coeff, rhs = -coeff, -rhs
                    fl = rhs // coeff
                    int_points[vname].update((fl - 1, fl, fl + 1, fl + 2))

    def check_eq_pair(lnode: ast.AST, linfo: ExprInfo, rnode: ast.AST, rinfo: ExprInfo) -> ExprInfo:
        if {linfo.kind, rinfo.kind} <= {"enum", "str"}:
            ev = linfo.enum_values or rinfo.enum_values
            if ev is None:
                raise SpecCompileError(f"{label}: bare string comparison requires an enum axis")
            if linfo.kind == "enum" and rinfo.kind == "enum" and linfo.enum_values != rinfo.enum_values:
                raise SpecCompileError(f"{label}: cannot compare enum axes with different value sets")
            _bind_enum_context(lnode, ev, node_enum_values, axes, label)
            _bind_enum_context(rnode, ev, node_enum_values, axes, label)
            return ExprInfo("enum", enum_values=ev)
        if linfo.kind != rinfo.kind:
            raise SpecCompileError(f"{label}: incompatible comparison between {linfo.kind} and {rinfo.kind}")
        if linfo.kind == "int":
            check_int_pair(linfo, rinfo)
        return rinfo

    def infer(n: ast.AST) -> ExprInfo:
        nonlocal needs_linear_solver
        if isinstance(n, ast.Constant):
            if isinstance(n.value, bool):
                return ExprInfo("bool", const_vals=frozenset({n.value}))
            if isinstance(n.value, int):
                return ExprInfo("int", const_vals=frozenset({n.value}), affine_forms=frozenset({(0, n.value)}))
            if isinstance(n.value, str):
                return ExprInfo("str", const_vals=frozenset({n.value}))
            raise SpecCompileError(f"{label}: unsupported literal {n.value!r}")

        if isinstance(n, ast.Name):
            if n.id not in axes:
                close = difflib.get_close_matches(n.id, list(axes.keys()), n=1)
                hint = f" (did you mean {close[0]!r}?)" if close else ""
                raise SpecCompileError(f"{label}: undeclared axis {n.id!r}{hint}")
            used_axes.add(n.id)
            ax = axes[n.id]
            if ax["type"] == "bool":
                return ExprInfo("bool")
            if ax["type"] == "int":
                return ExprInfo("int", int_axes=frozenset({n.id}), affine_forms=frozenset({(1, 0)}))
            ev = tuple(ax["values"])
            node_enum_values[id(n)] = ev
            return ExprInfo("enum", enum_values=ev)

        if isinstance(n, ast.UnaryOp):
            if isinstance(n.op, ast.Not):
                op_info = infer(n.operand)
                if op_info.kind != "bool":
                    raise SpecCompileError(f"{label}: 'not' requires a bool expression, got {op_info.kind}")
                cvals = frozenset({not v for v in op_info.const_vals}) if op_info.const_vals is not None else None
                return ExprInfo("bool", const_vals=cvals)
            if isinstance(n.op, ast.USub):
                op_info = infer(n.operand)
                if op_info.kind != "int":
                    raise SpecCompileError(f"{label}: unary '-' requires an int expression, got {op_info.kind}")
                if len(op_info.int_axes) <= 1 and op_info.affine_forms is not None:
                    aff = frozenset({(-a, -b) for a, b in op_info.affine_forms})
                    cvals = frozenset({-v for v in op_info.const_vals}) if (not op_info.int_axes and op_info.const_vals is not None) else None
                    return ExprInfo("int", int_axes=op_info.int_axes, const_vals=cvals, affine_forms=aff)
                needs_linear_solver = True
                return ExprInfo("int", int_axes=op_info.int_axes)
            raise SpecCompileError(f"{label}: unsupported unary operator {type(n.op).__name__}")

        if isinstance(n, ast.BoolOp):
            for val in n.values:
                t_info = infer(val)
                if t_info.kind != "bool":
                    raise SpecCompileError(f"{label}: boolean operator requires bool operands, got {t_info.kind}")
            return ExprInfo("bool")

        if isinstance(n, ast.IfExp):
            c_info = infer(n.test)
            b_info = infer(n.body)
            o_info = infer(n.orelse)
            if c_info.kind != "bool":
                raise SpecCompileError(f"{label}: conditional expression test must be bool, got {c_info.kind}")
            if {b_info.kind, o_info.kind} <= {"enum", "str"}:
                if b_info.kind == "enum" and o_info.kind == "enum":
                    if b_info.enum_values != o_info.enum_values:
                        raise SpecCompileError(f"{label}: conditional expression mixes enum axes with different value sets")
                    assert b_info.enum_values is not None
                    node_enum_values[id(n)] = b_info.enum_values
                    return ExprInfo("enum", enum_values=b_info.enum_values)
                if b_info.kind == "enum" or o_info.kind == "enum":
                    ev = b_info.enum_values or o_info.enum_values
                    assert ev is not None
                    _bind_enum_context(n.body, ev, node_enum_values, axes, label)
                    _bind_enum_context(n.orelse, ev, node_enum_values, axes, label)
                    node_enum_values[id(n)] = ev
                    return ExprInfo("enum", enum_values=ev)
                return ExprInfo("str", const_vals=(b_info.const_vals or frozenset()) | (o_info.const_vals or frozenset()))
            if b_info.kind != o_info.kind:
                raise SpecCompileError(
                    f"{label}: conditional expression branches have mismatched types {b_info.kind} and {o_info.kind}"
                )
            if b_info.kind == "int":
                comb_axes = b_info.int_axes | o_info.int_axes
                if len(comb_axes) <= 1 and b_info.affine_forms is not None and o_info.affine_forms is not None:
                    aff = b_info.affine_forms | o_info.affine_forms
                    cvals = (b_info.const_vals | o_info.const_vals) if (not comb_axes and b_info.const_vals and o_info.const_vals) else None
                    return ExprInfo("int", int_axes=comb_axes, const_vals=cvals, affine_forms=aff)
                needs_linear_solver = True
                return ExprInfo("int", int_axes=comb_axes)
            return ExprInfo("bool")

        if isinstance(n, ast.BinOp):
            if not isinstance(n.op, (ast.Add, ast.Sub, ast.Mult)):
                raise SpecCompileError(f"{label}: unsupported binary operator {type(n.op).__name__}")
            l_info = infer(n.left)
            r_info = infer(n.right)
            if l_info.kind != "int" or r_info.kind != "int":
                raise SpecCompileError(f"{label}: arithmetic requires int operands, got {l_info.kind} and {r_info.kind}")
            if isinstance(n.op, ast.Mult) and l_info.int_axes and r_info.int_axes:
                raise SpecCompileError(f"{label}: non-linear variable*variable multiplication is unsupported")
            comb_axes = l_info.int_axes | r_info.int_axes
            if len(comb_axes) <= 1 and l_info.affine_forms is not None and r_info.affine_forms is not None:
                aff_set: set[tuple[int, int]] = set()
                for a1, b1 in l_info.affine_forms:
                    for a2, b2 in r_info.affine_forms:
                        if isinstance(n.op, ast.Add):
                            aff_set.add((a1 + a2, b1 + b2))
                        elif isinstance(n.op, ast.Sub):
                            aff_set.add((a1 - a2, b1 - b2))
                        else:
                            aff_set.add((a1 * b2 + a2 * b1, b1 * b2))
                cvals = frozenset({b for _, b in aff_set}) if not comb_axes else None
                return ExprInfo("int", int_axes=comb_axes, const_vals=cvals, affine_forms=frozenset(aff_set))
            needs_linear_solver = True
            return ExprInfo("int", int_axes=comb_axes)

        if isinstance(n, ast.Compare):
            operands = [n.left] + n.comparators
            prev_node = operands[0]
            prev_info = infer(prev_node)
            for op, right_node in zip(n.ops, operands[1:]):
                if isinstance(op, (ast.In, ast.NotIn)):
                    if not isinstance(right_node, (ast.Tuple, ast.List)) or not right_node.elts:
                        raise SpecCompileError(f"{label}: 'in' / 'not in' requires a non-empty tuple or list literal")
                    elt_pairs = [(elt, infer(elt)) for elt in right_node.elts]
                    all_pairs = [(prev_node, prev_info), *elt_pairs]
                    if any(inf.kind in ("enum", "str") for _, inf in all_pairs):
                        if not all(inf.kind in ("enum", "str") for _, inf in all_pairs):
                            raise SpecCompileError(f"{label}: incompatible types inside enum/string membership check")
                        ev_set = {inf.enum_values for _, inf in all_pairs if inf.kind == "enum" and inf.enum_values is not None}
                        if not ev_set:
                            raise SpecCompileError(f"{label}: bare string membership requires an enum axis")
                        if len(ev_set) > 1:
                            raise SpecCompileError(f"{label}: membership mixes enum axes with different value sets")
                        ev = next(iter(ev_set))
                        for item_node, _ in all_pairs:
                            _bind_enum_context(item_node, ev, node_enum_values, axes, label)
                    else:
                        if not all(inf.kind == prev_info.kind for _, inf in elt_pairs):
                            raise SpecCompileError(f"{label}: membership elements must match {prev_info.kind}")
                        if prev_info.kind == "int":
                            for _, einfo in elt_pairs:
                                check_int_pair(prev_info, einfo)
                    prev_node = right_node
                    prev_info = ExprInfo("seq")
                else:
                    cur_info = infer(right_node)
                    if isinstance(op, (ast.Eq, ast.NotEq)):
                        cur_info = check_eq_pair(prev_node, prev_info, right_node, cur_info)
                    elif isinstance(op, (ast.Lt, ast.LtE, ast.Gt, ast.GtE)):
                        if prev_info.kind != "int" or cur_info.kind != "int":
                            raise SpecCompileError(
                                f"{label}: ordering comparison requires int operands, got {prev_info.kind} and {cur_info.kind}"
                            )
                        check_int_pair(prev_info, cur_info)
                    else:
                        raise SpecCompileError(f"{label}: unsupported comparison operator {type(op).__name__}")
                    prev_node = right_node
                    prev_info = cur_info
            return ExprInfo("bool")

        raise SpecCompileError(f"{label}: unsupported syntax node {type(n).__name__}")

    top_info = infer(node)
    if top_info.kind != "bool":
        raise SpecCompileError(f"{label}: guard must evaluate to bool, got {top_info.kind}")
    return int_points, needs_linear_solver, used_axes


def is_literal_true(node: ast.AST) -> bool:
    return isinstance(node, ast.Constant) and node.value is True


def eval_guard(node: ast.AST, env: dict[str, Any]) -> Any:
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        return env[node.id]
    if isinstance(node, ast.UnaryOp):
        if isinstance(node.op, ast.Not):
            return not eval_guard(node.operand, env)
        if isinstance(node.op, ast.USub):
            return -eval_guard(node.operand, env)
    if isinstance(node, ast.BoolOp):
        if isinstance(node.op, ast.And):
            return all(eval_guard(v, env) for v in node.values)
        if isinstance(node.op, ast.Or):
            return any(eval_guard(v, env) for v in node.values)
    if isinstance(node, ast.IfExp):
        return eval_guard(node.body, env) if eval_guard(node.test, env) else eval_guard(node.orelse, env)
    if isinstance(node, ast.BinOp):
        lv, rv = eval_guard(node.left, env), eval_guard(node.right, env)
        if isinstance(node.op, ast.Add):
            return lv + rv
        if isinstance(node.op, ast.Sub):
            return lv - rv
        if isinstance(node.op, ast.Mult):
            return lv * rv
    if isinstance(node, (ast.Tuple, ast.List)):
        return [eval_guard(e, env) for e in node.elts]
    if isinstance(node, ast.Compare):
        cur = eval_guard(node.left, env)
        for op, comp in zip(node.ops, node.comparators):
            nxt = eval_guard(comp, env)
            if isinstance(op, ast.Eq):
                ok = cur == nxt
            elif isinstance(op, ast.NotEq):
                ok = cur != nxt
            elif isinstance(op, ast.Lt):
                ok = cur < nxt
            elif isinstance(op, ast.LtE):
                ok = cur <= nxt
            elif isinstance(op, ast.Gt):
                ok = cur > nxt
            elif isinstance(op, ast.GtE):
                ok = cur >= nxt
            elif isinstance(op, ast.In):
                ok = cur in nxt
            elif isinstance(op, ast.NotIn):
                ok = cur not in nxt
            else:
                raise SpecCompileError(f"Unsupported runtime op {type(op).__name__}")
            if not ok:
                return False
            cur = nxt
        return True
    raise SpecCompileError(f"Unsupported runtime node {type(node).__name__}")


# --- SMT-LIB 2 Compiler & Batch Z3 Runner ---

def ast_to_smt(
    node: ast.AST,
    axes: dict[str, dict[str, Any]],
    node_enum_values: dict[int, tuple[str, ...]],
) -> str:
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool):
            return "true" if node.value else "false"
        if isinstance(node.value, int):
            return str(node.value) if node.value >= 0 else f"(- {-node.value})"
        if isinstance(node.value, str):
            ev = node_enum_values.get(id(node))
            if ev is None:
                raise SpecCompileError(f"Cannot lower bare constant {node.value!r} without enum context")
            return str(ev.index(node.value))
    if isinstance(node, ast.Name):
        return f"|ax_{node.id}|"
    if isinstance(node, ast.UnaryOp):
        if isinstance(node.op, ast.Not):
            return f"(not {ast_to_smt(node.operand, axes, node_enum_values)})"
        if isinstance(node.op, ast.USub):
            return f"(- {ast_to_smt(node.operand, axes, node_enum_values)})"
    if isinstance(node, ast.BoolOp):
        op = "and" if isinstance(node.op, ast.And) else "or"
        return f"({op} {' '.join(ast_to_smt(v, axes, node_enum_values) for v in node.values)})"
    if isinstance(node, ast.IfExp):
        return (
            f"(ite {ast_to_smt(node.test, axes, node_enum_values)} "
            f"{ast_to_smt(node.body, axes, node_enum_values)} "
            f"{ast_to_smt(node.orelse, axes, node_enum_values)})"
        )
    if isinstance(node, ast.BinOp):
        op = {ast.Add: "+", ast.Sub: "-", ast.Mult: "*"}[type(node.op)]
        return f"({op} {ast_to_smt(node.left, axes, node_enum_values)} {ast_to_smt(node.right, axes, node_enum_values)})"
    if isinstance(node, ast.Compare):
        operands = [node.left] + node.comparators
        conj: list[str] = []
        for op, left, right in zip(node.ops, operands, operands[1:]):
            if isinstance(op, (ast.In, ast.NotIn)):
                assert isinstance(right, (ast.Tuple, ast.List))
                ls = ast_to_smt(left, axes, node_enum_values)
                eqs = [f"(= {ls} {ast_to_smt(elt, axes, node_enum_values)})" for elt in right.elts]
                disj = eqs[0] if len(eqs) == 1 else f"(or {' '.join(eqs)})"
                conj.append(disj if isinstance(op, ast.In) else f"(not {disj})")
            elif isinstance(op, (ast.Eq, ast.NotEq)):
                ls = ast_to_smt(left, axes, node_enum_values)
                rs = ast_to_smt(right, axes, node_enum_values)
                eq = f"(= {ls} {rs})"
                conj.append(eq if isinstance(op, ast.Eq) else f"(not {eq})")
            else:
                sop = {ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">="}[type(op)]
                conj.append(f"({sop} {ast_to_smt(left, axes, node_enum_values)} {ast_to_smt(right, axes, node_enum_values)})")
        return conj[0] if len(conj) == 1 else f"(and {' '.join(conj)})"
    raise SpecCompileError(f"Unsupported SMT lowering for {type(node).__name__}")


def _parse_smt_tokens(text: str) -> list[Any]:
    token_re = re.compile(r"\s*(\(|\)|\|[^|]*\||[^\s()]+)")
    pos = 0
    stack: list[list[Any]] = [[]]
    while pos < len(text):
        m = token_re.match(text, pos)
        if not m:
            break
        tok = m.group(1)
        pos = m.end()
        if tok == "(":
            new_list: list[Any] = []
            stack[-1].append(new_list)
            stack.append(new_list)
        elif tok == ")":
            if len(stack) > 1:
                stack.pop()
        else:
            stack[-1].append(tok)
    return stack[0]


def _smt_val_to_py(sexp: Any, ax_spec: dict[str, Any]) -> Any:
    t = ax_spec["type"]
    if t == "bool":
        return sexp == "true"
    if isinstance(sexp, list) and len(sexp) == 2 and sexp[0] == "-":
        raw_int = -int(sexp[1])
    else:
        raw_int = int(sexp)
    if t == "enum":
        return ax_spec["values"][raw_int]
    return raw_int


def _env_to_smt_not_eq(env: dict[str, Any], axes: dict[str, dict[str, Any]]) -> str:
    """SMT formula asserting that the assignment differs from `env` on at least one axis."""
    eqs: list[str] = []
    for k, val in env.items():
        ax = axes[k]
        sym = f"|ax_{k}|"
        if ax["type"] == "bool":
            eqs.append(f"(= {sym} {'true' if val else 'false'})")
        elif ax["type"] == "enum":
            eqs.append(f"(= {sym} {ax['values'].index(val)})")
        else:
            sval = str(val) if val >= 0 else f"(- {-val})"
            eqs.append(f"(= {sym} {sval})")
    return f"(not (and {' '.join(eqs)}))"


def verify_with_z3(
    z3_bin: str,
    axes: dict[str, dict[str, Any]],
    node_enum_values: dict[int, tuple[str, ...]],
    invariants: list[ast.AST],
    impossible: list[dict[str, Any]],
    rules: list[dict[str, Any]],
    eval_mode: str,
    allow_catchall: bool,
    max_witnesses: int,
    sm_axis: str | None = None,
) -> tuple[dict[str, Any], set[tuple[str, str]], set[str]]:
    axis_names = list(axes.keys())
    get_vals = " ".join(f"|ax_{k}|" for k in axis_names)

    base: list[str] = ["(set-option :produce-models true)"]
    bounds_conj: list[str] = ["true"]
    for k, ax in axes.items():
        sym = f"|ax_{k}|"
        if ax["type"] == "bool":
            base.append(f"(declare-const {sym} Bool)")
        elif ax["type"] == "enum":
            base.append(f"(declare-const {sym} Int)")
            hi = len(ax["values"]) - 1
            bounds_conj.append(f"(and (>= {sym} 0) (<= {sym} {hi}))")
        else:
            base.append(f"(declare-const {sym} Int)")
            if ax["min"] is not None:
                lo_s = str(ax["min"]) if ax["min"] >= 0 else f"(- {-ax['min']})"
                bounds_conj.append(f"(>= {sym} {lo_s})")
            if ax["max"] is not None:
                hi_s = str(ax["max"]) if ax["max"] >= 0 else f"(- {-ax['max']})"
                bounds_conj.append(f"(<= {sym} {hi_s})")

    base.append(f"(define-fun |in_bounds| () Bool (and {' '.join(bounds_conj)}))")
    inv_conj = ["|in_bounds|"] + [ast_to_smt(inv, axes, node_enum_values) for inv in invariants]
    base.append(f"(define-fun |in_invariants| () Bool (and {' '.join(inv_conj)}))")

    for i, imp in enumerate(impossible):
        base.append(f"(define-fun |imp_{i}| () Bool {ast_to_smt(imp['ast'], axes, node_enum_values)})")
    not_imp = ["|in_invariants|"] + [f"(not |imp_{i}|)" for i in range(len(impossible))]
    base.append(f"(define-fun |valid| () Bool (and {' '.join(not_imp)}))")

    for i, r in enumerate(rules):
        base.append(f"(define-fun |rule_{i}| () Bool {ast_to_smt(r['ast'], axes, node_enum_values)})")
    any_rule = f"(or {' '.join(f'|rule_{i}|' for i in range(len(rules)))})" if rules else "false"
    base.append(f"(define-fun |any_rule| () Bool {any_rule})")

    def run_queries(queries: list[tuple[str, str, bool]]) -> dict[str, tuple[str, dict[str, Any] | None]]:
        lines = list(base)
        for qid, assertion, want_model in queries:
            lines.append("(push)")
            lines.append(f"(assert {assertion})")
            lines.append(f'(echo "TAG:{qid}")')
            lines.append("(check-sat)")
            if want_model:
                lines.append(f"(get-value ({get_vals}))")
            lines.append("(pop)")
        try:
            proc = subprocess.run(
                [z3_bin, "-v:0", "-smt2", "-in"],
                input="\n".join(lines) + "\n",
                text=True,
                capture_output=True,
                timeout=30,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise SpecCompileError("z3 solver timed out after 30s") from exc
        except OSError as exc:
            raise SpecCompileError(f"Failed to execute z3 ({z3_bin}): {exc}") from exc
        out = proc.stdout
        if proc.returncode not in (0, 1) and "TAG:" not in out:
            raise SpecCompileError(f"z3 execution failed: {proc.stderr.strip() or out.strip()}")
        results: dict[str, tuple[str, dict[str, Any] | None]] = {}
        chunks = out.split("TAG:")[1:]
        for ch in chunks:
            nl = ch.find("\n")
            qid = ch[:nl].strip().strip('"')
            rest = ch[nl + 1 :].strip()
            first_line = rest.splitlines()[0].strip() if rest else "unknown"
            if first_line == "sat":
                sexps = _parse_smt_tokens("\n".join(rest.splitlines()[1:]))
                env: dict[str, Any] = {}
                if sexps and isinstance(sexps[0], list):
                    for pair in sexps[0]:
                        if isinstance(pair, list) and len(pair) == 2:
                            raw_k = str(pair[0]).strip("|")
                            if raw_k.startswith("ax_"):
                                k = raw_k[3:]
                                env[k] = _smt_val_to_py(pair[1], axes[k])
                results[qid] = ("sat", env)
            elif first_line == "unsat":
                results[qid] = ("unsat", None)
            else:
                raise SpecCompileError(f"z3 returned {first_line!r} on query {qid}")
        missing_qids = [qid for qid, _, _ in queries if qid not in results]
        if missing_qids:
            raise SpecCompileError(
                f"z3 exited prematurely (code {proc.returncode}) before answering {missing_qids[0]!r}: "
                f"{proc.stderr.strip() or out.strip()}"
            )
        return results

    q1: list[tuple[str, str, bool]] = [("domain_valid", "|valid|", True)]
    if sm_axis is not None:
        for s_idx in range(len(axes[sm_axis]["values"])):
            q1.append((f"sm_valid_{s_idx}", f"(and |valid| (= |ax_{sm_axis}| {s_idx}))", False))
    for i in range(len(impossible)):
        q1.append((f"imp_{i}", f"(and |in_invariants| |imp_{i}|)", False))
    for i in range(len(rules)):
        q1.append((f"reach_{i}", f"(and |valid| |rule_{i}|)", True))
        if not allow_catchall:
            q1.append((f"not_taut_{i}", f"(and |valid| (not |rule_{i}|))", False))
        if eval_mode == "ordered" and i > 0:
            prior = f"(or {' '.join(f'|rule_{k}|' for k in range(i))})"
            q1.append((f"unshadow_{i}", f"(and |valid| |rule_{i}| (not {prior}))", True))
        if sm_axis is not None:
            active_i = (
                f"(and |valid| |rule_{i}|)"
                if (eval_mode == "disjoint" or i == 0)
                else f"(and |valid| |rule_{i}| (not (or {' '.join(f'|rule_{k}|' for k in range(i))})))"
            )
            for s_idx, s_val in enumerate(axes[sm_axis]["values"]):
                if s_val != rules[i]["next_state"]:
                    q1.append((f"sm_{i}_{s_idx}", f"(and {active_i} (= |ax_{sm_axis}| {s_idx}))", False))

    if eval_mode == "disjoint":
        for i in range(len(rules)):
            for j in range(i + 1, len(rules)):
                if rules[i]["outcome"] != rules[j]["outcome"] or rules[i].get("next_state") != rules[j].get("next_state"):
                    q1.append((f"conflict_{i}_{j}", f"(and |valid| |rule_{i}| |rule_{j}|)", True))
                else:
                    q1.append((f"same_ov_{i}_{j}", f"(and |valid| |rule_{i}| |rule_{j}|)", True))

    res1 = run_queries(q1)
    if res1["domain_valid"][0] != "sat" or res1["domain_valid"][1] is None:
        raise SpecCompileError("EMPTY_DOMAIN: zero valid points remain after applying axis bounds, invariants, and impossible exclusions")

    if not allow_catchall and any(res1[f"not_taut_{i}"][0] == "unsat" for i in range(len(rules))):
        w0 = res1["domain_valid"][1]
        second_res = run_queries([("domain_second", f"(and |valid| {_env_to_smt_not_eq(w0, axes)})", False)])
        has_multiple_valid = second_res["domain_second"][0] == "sat"
        for i, r in enumerate(rules):
            if res1[f"not_taut_{i}"][0] == "unsat" and (has_multiple_valid or not r["used_axes"]):
                raise SpecCompileError(
                    f"WILDCARD_FORBIDDEN: rule {r['id']!r} ({r['when']!r}) matches 100% of the valid domain; "
                    "state explicit branch conditions or pass --allow-catchall"
                )

    sm_edges: set[tuple[str, str]] = set()
    valid_sm_states: set[str] = set()
    if sm_axis is not None:
        for s_idx, s_val in enumerate(axes[sm_axis]["values"]):
            if res1[f"sm_valid_{s_idx}"][0] == "sat":
                valid_sm_states.add(s_val)
        for i, r in enumerate(rules):
            for s_idx, s_val in enumerate(axes[sm_axis]["values"]):
                if s_val != r["next_state"] and res1[f"sm_{i}_{s_idx}"][0] == "sat":
                    sm_edges.add((s_val, r["next_state"]))

    uncovered: list[dict[str, Any]] = []
    block_assertions: list[str] = []
    for w_idx in range(max_witnesses):
        cond = "(and |valid| (not |any_rule|)" + (" " + " ".join(block_assertions) if block_assertions else "") + ")"
        ures = run_queries([(f"uncov_{w_idx}", cond, True)])[f"uncov_{w_idx}"]
        if ures[0] != "sat" or not ures[1]:
            break
        uncovered.append(ures[1])
        block_assertions.append(_env_to_smt_not_eq(ures[1], axes))

    return _assemble_verdict("z3", rules, impossible, eval_mode, res1, uncovered), sm_edges, valid_sm_states


# --- Pure-Python Exact Elementary-Interval + Cartesian Solver ---

def verify_with_python(
    axes: dict[str, dict[str, Any]],
    invariants: list[ast.AST],
    impossible: list[dict[str, Any]],
    rules: list[dict[str, Any]],
    int_points: dict[str, set[int]],
    needs_linear_solver: bool,
    eval_mode: str,
    allow_catchall: bool,
    max_witnesses: int,
    sm_axis: str | None = None,
) -> tuple[dict[str, Any], set[tuple[str, str]], set[str]]:
    if needs_linear_solver:
        raise SpecCompileError(
            "NEEDS_Z3_BACKEND: spec uses cross-variable arithmetic or comparisons, "
            "which require 'z3' on PATH"
        )
    domain_lists: list[list[Any]] = []
    axis_names = list(axes.keys())
    total_cells = 1
    for k in axis_names:
        ax = axes[k]
        if ax["type"] == "bool":
            vals: list[Any] = [False, True]
        elif ax["type"] == "enum":
            vals = list(ax["values"])
        else:
            if ax["min"] is None or ax["max"] is None:
                raise SpecCompileError(
                    f"NEEDS_Z3_BACKEND: int axis {k!r} omits 'min'/'max' bounds; "
                    "provide finite bounds or install 'z3'"
                )
            lo, hi = ax["min"], ax["max"]
            pts = {lo, hi}
            if lo + 1 <= hi:
                pts.add(lo + 1)
            for p in int_points.get(k, set()):
                if lo <= p <= hi:
                    pts.add(p)
            vals = sorted(pts)
        total_cells *= len(vals)
        if total_cells > MAX_PYTHON_CELLS:
            raise SpecCompileError(
                f"Python partition cell count ({total_cells}) exceeds {MAX_PYTHON_CELLS}; "
                "install 'z3' for large symbolic spaces"
            )
        domain_lists.append(vals)

    in_inv_envs: list[dict[str, Any]] = []
    for tup in itertools.product(*domain_lists):
        env = dict(zip(axis_names, tup))
        if all(bool(eval_guard(inv, env)) for inv in invariants):
            in_inv_envs.append(env)

    imp_hits = [False] * len(impossible)
    valid_envs: list[dict[str, Any]] = []
    for env in in_inv_envs:
        excluded = False
        for i, imp in enumerate(impossible):
            if bool(eval_guard(imp["ast"], env)):
                imp_hits[i] = True
                excluded = True
        if not excluded:
            valid_envs.append(env)

    if not valid_envs:
        raise SpecCompileError("EMPTY_DOMAIN: zero valid points remain after applying axis bounds, invariants, and impossible exclusions")

    has_multiple_valid = len(valid_envs) >= 2
    res1: dict[str, tuple[str, dict[str, Any] | None]] = {
        "domain_valid": ("sat", valid_envs[0]),
    }
    for i, hit in enumerate(imp_hits):
        res1[f"imp_{i}"] = ("sat" if hit else "unsat", None)

    rule_matches: list[list[bool]] = [[bool(eval_guard(r["ast"], env)) for env in valid_envs] for r in rules]

    for i, r in enumerate(rules):
        first_env = next((valid_envs[idx] for idx, m in enumerate(rule_matches[i]) if m), None)
        res1[f"reach_{i}"] = ("sat", first_env) if first_env is not None else ("unsat", None)
        all_match = all(rule_matches[i])
        if not allow_catchall and all_match and (has_multiple_valid or not r["used_axes"]):
            raise SpecCompileError(
                f"WILDCARD_FORBIDDEN: rule {r['id']!r} ({r['when']!r}) matches 100% of the valid domain; "
                "state explicit branch conditions or pass --allow-catchall"
            )
        if eval_mode == "ordered" and i > 0:
            unsh_env = next(
                (
                    valid_envs[idx]
                    for idx in range(len(valid_envs))
                    if rule_matches[i][idx] and not any(rule_matches[k][idx] for k in range(i))
                ),
                None,
            )
            res1[f"unshadow_{i}"] = ("sat", unsh_env) if unsh_env is not None else ("unsat", None)

    if eval_mode == "disjoint":
        for i in range(len(rules)):
            for j in range(i + 1, len(rules)):
                ov_env = next(
                    (valid_envs[idx] for idx in range(len(valid_envs)) if rule_matches[i][idx] and rule_matches[j][idx]),
                    None,
                )
                key_prefix = (
                    "conflict"
                    if (rules[i]["outcome"] != rules[j]["outcome"] or rules[i].get("next_state") != rules[j].get("next_state"))
                    else "same_ov"
                )
                res1[f"{key_prefix}_{i}_{j}"] = ("sat", ov_env) if ov_env is not None else ("unsat", None)

    sm_edges: set[tuple[str, str]] = set()
    valid_sm_states: set[str] = set()
    if sm_axis is not None:
        for idx, env in enumerate(valid_envs):
            src = env[sm_axis]
            valid_sm_states.add(src)
            if eval_mode == "ordered":
                first_hit = next((i for i in range(len(rules)) if rule_matches[i][idx]), None)
                if first_hit is not None and src != rules[first_hit]["next_state"]:
                    sm_edges.add((src, rules[first_hit]["next_state"]))
            else:
                for i in range(len(rules)):
                    if rule_matches[i][idx] and src != rules[i]["next_state"]:
                        sm_edges.add((src, rules[i]["next_state"]))

    uncovered: list[dict[str, Any]] = []
    for idx, env in enumerate(valid_envs):
        if not any(rule_matches[r_idx][idx] for r_idx in range(len(rules))):
            uncovered.append(env)
            if len(uncovered) >= max_witnesses:
                break

    return _assemble_verdict("python", rules, impossible, eval_mode, res1, uncovered), sm_edges, valid_sm_states


def _assemble_verdict(
    backend: str,
    rules: list[dict[str, Any]],
    impossible: list[dict[str, Any]],
    eval_mode: str,
    res1: dict[str, tuple[str, dict[str, Any] | None]],
    uncovered: list[dict[str, Any]],
) -> dict[str, Any]:
    defects: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    test_vectors: list[dict[str, Any]] = []

    for u in uncovered:
        defects.append({
            "kind": "UNCOVERED_CASE",
            "message": "Valid domain input matches zero rules",
            "witness": u,
        })

    for i, imp in enumerate(impossible):
        if res1[f"imp_{i}"][0] != "sat":
            defects.append({
                "kind": "VACUOUS_IMPOSSIBLE",
                "message": f"Impossible exclusion #{i + 1} ({imp['when']!r}) matches zero points satisfying axis bounds and invariants",
                "reason": imp["reason"],
            })

    for i, r in enumerate(rules):
        st, wit = res1[f"reach_{i}"]
        if st != "sat":
            defects.append({
                "kind": "DEAD_RULE",
                "rule": r["id"],
                "when": r["when"],
                "message": f"Rule {r['id']!r} is unreachable on the valid domain",
            })
        elif eval_mode == "ordered" and i > 0:
            ust, uwit = res1[f"unshadow_{i}"]
            if ust != "sat":
                defects.append({
                    "kind": "SHADOWED_RULE",
                    "rule": r["id"],
                    "when": r["when"],
                    "message": f"Rule {r['id']!r} is completely shadowed by earlier rules",
                })
            elif uwit is not None:
                vec = {"rule": r["id"], "input": uwit, "outcome": r["outcome"]}
                if "next_state" in r:
                    vec["next_state"] = r["next_state"]
                test_vectors.append(vec)
        elif wit is not None:
            vec = {"rule": r["id"], "input": wit, "outcome": r["outcome"]}
            if "next_state" in r:
                vec["next_state"] = r["next_state"]
            test_vectors.append(vec)

    if eval_mode == "disjoint":
        for i in range(len(rules)):
            for j in range(i + 1, len(rules)):
                ckey = f"conflict_{i}_{j}"
                skey = f"same_ov_{i}_{j}"
                if ckey in res1 and res1[ckey][0] == "sat":
                    defects.append({
                        "kind": "CONFLICTING_RULES",
                        "rules": [rules[i]["id"], rules[j]["id"]],
                        "outcomes": [rules[i]["outcome"], rules[j]["outcome"]],
                        "message": (
                            f"Rules {rules[i]['id']!r} ({rules[i]['outcome']!r}) and "
                            f"{rules[j]['id']!r} ({rules[j]['outcome']!r}) both fire on the same valid input"
                        ),
                        "witness": res1[ckey][1],
                    })
                elif skey in res1 and res1[skey][0] == "sat":
                    warnings.append({
                        "kind": "SAME_OUTCOME_OVERLAP",
                        "rules": [rules[i]["id"], rules[j]["id"]],
                        "outcome": rules[i]["outcome"],
                        "witness": res1[skey][1],
                    })

    return {
        "backend": backend,
        "eval_mode": eval_mode,
        "defects": defects,
        "warnings": warnings,
        "test_vectors": test_vectors,
    }


def validate_state_machine_config(
    raw_sm: Any,
    axes: dict[str, dict[str, Any]],
    rules: list[dict[str, Any]],
) -> tuple[str | None, set[str]]:
    if raw_sm is None:
        return None, set()
    if not isinstance(raw_sm, dict):
        raise SpecCompileError("'state_machine' must be an object with 'axis', optional 'initial', and optional 'terminal'")
    _reject_unknown_keys(raw_sm, {"axis", "initial", "terminal"}, "'state_machine'")
    sm_axis = raw_sm.get("axis")
    if not isinstance(sm_axis, str) or sm_axis not in axes or axes[sm_axis]["type"] != "enum":
        raise SpecCompileError("'state_machine.axis' must name a declared enum axis")
    states = set(axes[sm_axis]["values"])
    initial = raw_sm.get("initial")
    if initial is None:
        raise SpecCompileError("'state_machine.initial' is required when 'state_machine' is enabled")
    if isinstance(initial, str):
        initials = {initial}
    elif isinstance(initial, list) and all(isinstance(s, str) for s in initial) and initial:
        initials = set(initial)
    else:
        raise SpecCompileError("'state_machine.initial' must be a state string or non-empty list of states")
    unknown_init = initials - states
    if unknown_init:
        raise SpecCompileError(f"'state_machine.initial' references undeclared states: {sorted(unknown_init)}")

    terminals_raw = raw_sm.get("terminal", [])
    if not isinstance(terminals_raw, list) or not all(isinstance(s, str) for s in terminals_raw):
        raise SpecCompileError("'state_machine.terminal' must be a list of state strings")
    unknown_term = set(terminals_raw) - states
    if unknown_term:
        raise SpecCompileError(f"'state_machine.terminal' references undeclared states: {sorted(unknown_term)}")

    for r in rules:
        if "next_state" not in r:
            raise SpecCompileError(f"Rule {r['id']!r} must specify 'next_state' when 'state_machine' is enabled")
        ns = r["next_state"]
        if not isinstance(ns, str) or ns not in states:
            raise SpecCompileError(f"Rule {r['id']!r} 'next_state' {ns!r} is not a valid {sm_axis!r} enum literal")

    return sm_axis, initials


def check_state_machine_reachability(
    sm_axis: str | None,
    initials: set[str],
    axes: dict[str, dict[str, Any]],
    sm_edges: set[tuple[str, str]],
    valid_sm_states: set[str],
    defects: list[dict[str, Any]],
) -> None:
    if sm_axis is None or not initials:
        return
    adj: dict[str, set[str]] = {s: set() for s in axes[sm_axis]["values"]}
    for src, dst in sm_edges:
        adj[src].add(dst)
    live_initials = initials & valid_sm_states
    visited = set(live_initials)
    queue: deque[str] = deque(live_initials)
    while queue:
        cur = queue.popleft()
        for nxt in adj.get(cur, ()):
            if nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)
    for s in axes[sm_axis]["values"]:
        if s not in visited:
            defects.append({
                "kind": "UNREACHABLE_STATE",
                "state": s,
                "message": f"State {s!r} in axis {sm_axis!r} is unreachable from valid initial state(s) {sorted(initials)}",
            })


def run_spec(
    spec: dict[str, Any],
    *,
    backend_pref: str = "auto",
    allow_catchall: bool = False,
    strict_disjoint: bool = False,
    max_witnesses: int = 5,
) -> dict[str, Any]:
    if not isinstance(spec, dict):
        raise SpecCompileError("Spec root must be a JSON object")

    _reject_unknown_keys(
        spec,
        {"name", "description", "axes", "invariants", "impossible", "eval_mode", "state_machine", "rules"},
        "Spec root",
    )

    axes = normalize_axes(spec.get("axes"))
    eval_mode = spec.get("eval_mode", "disjoint")
    if eval_mode not in ("disjoint", "ordered"):
        raise SpecCompileError("'eval_mode' must be 'disjoint' or 'ordered'")

    all_int_points: dict[str, set[int]] = {k: set() for k, v in axes.items() if v["type"] == "int"}
    node_enum_values: dict[int, tuple[str, ...]] = {}
    needs_linear_solver = any(v["type"] == "int" and (v["min"] is None or v["max"] is None) for v in axes.values())

    def merge_points(pts: dict[str, set[int]], lin: bool) -> None:
        nonlocal needs_linear_solver
        if lin:
            needs_linear_solver = True
        for k, s in pts.items():
            all_int_points[k].update(s)

    raw_invs = spec.get("invariants", [])
    if not isinstance(raw_invs, list):
        raise SpecCompileError("'invariants' must be a list of boolean expression strings")
    invariants: list[ast.AST] = []
    for idx, inv_s in enumerate(raw_invs):
        node = parse_guard(inv_s, f"invariants[{idx}]")
        pts, lin, _ = analyze_guard(node, axes, node_enum_values, f"invariants[{idx}]")
        merge_points(pts, lin)
        invariants.append(node)

    raw_imp = spec.get("impossible", [])
    if not isinstance(raw_imp, list):
        raise SpecCompileError("'impossible' must be a list of {'when': ..., 'reason': ...} objects")
    impossible: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_imp):
        if not isinstance(item, dict):
            raise SpecCompileError(f"impossible[{idx}] must be an object with 'when' and 'reason'")
        _reject_unknown_keys(item, {"when", "reason"}, f"impossible[{idx}]")
        reason = item.get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise SpecCompileError(
                f"impossible[{idx}] requires a non-empty domain 'reason' explaining why upstream invariants forbid it"
            )
        node = parse_guard(item.get("when"), f"impossible[{idx}].when")
        if is_literal_true(node):
            raise SpecCompileError(f"impossible[{idx}].when cannot be literal True")
        pts, lin, _ = analyze_guard(node, axes, node_enum_values, f"impossible[{idx}].when")
        merge_points(pts, lin)
        impossible.append({"when": item["when"], "reason": reason.strip(), "ast": node})

    raw_rules = spec.get("rules")
    if not isinstance(raw_rules, list) or len(raw_rules) == 0:
        raise SpecCompileError("'rules' must be a non-empty list of rule objects (zero rules cannot pass vacuously)")
    rules: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, r in enumerate(raw_rules):
        if not isinstance(r, dict):
            raise SpecCompileError(f"rules[{idx}] must be an object")
        _reject_unknown_keys(r, {"id", "when", "outcome", "next_state"}, f"rules[{idx}]")
        rid = f"R{idx + 1}" if ("id" not in r or r["id"] is None) else r["id"]
        if not isinstance(rid, str) or not rid.strip():
            raise SpecCompileError(f"rules[{idx}].id must be a non-empty string")
        if rid in seen_ids:
            raise SpecCompileError(f"Duplicate rule id {rid!r}")
        seen_ids.add(rid)
        outcome = r.get("outcome")
        if not isinstance(outcome, str) or not outcome.strip():
            raise SpecCompileError(f"Rule {rid!r} requires a non-empty 'outcome' string")
        node = parse_guard(r.get("when"), f"rule {rid!r}.when")
        if not allow_catchall and is_literal_true(node):
            raise SpecCompileError(
                f"WILDCARD_FORBIDDEN: rule {rid!r} uses literal True catch-all; "
                "enumerate explicit conditions or pass --allow-catchall"
            )
        pts, lin, used = analyze_guard(node, axes, node_enum_values, f"rule {rid!r}.when")
        merge_points(pts, lin)
        entry: dict[str, Any] = {
            "id": rid,
            "when": r["when"],
            "outcome": outcome.strip(),
            "ast": node,
            "used_axes": sorted(used),
        }
        if "next_state" in r:
            if not isinstance(r["next_state"], str) or not r["next_state"].strip():
                raise SpecCompileError(f"Rule {rid!r} 'next_state' must be a non-empty string")
            entry["next_state"] = r["next_state"]
        rules.append(entry)

    sm_axis, sm_initials = validate_state_machine_config(spec.get("state_machine"), axes, rules)

    z3_bin = shutil.which("z3")
    if backend_pref == "z3":
        if not z3_bin:
            raise SpecCompileError("Requested --backend z3, but 'z3' binary was not found on PATH")
        chosen = "z3"
    elif backend_pref == "python":
        chosen = "python"
    else:
        chosen = "z3" if (z3_bin and needs_linear_solver) else ("python" if not needs_linear_solver else "z3")
        if chosen == "z3" and not z3_bin:
            chosen = "python"  # verify_with_python will emit an exact NEEDS_Z3_BACKEND diagnostic

    if chosen == "z3":
        assert z3_bin is not None
        verdict, sm_edges, valid_sm_states = verify_with_z3(
            z3_bin, axes, node_enum_values, invariants, impossible, rules, eval_mode, allow_catchall, max_witnesses, sm_axis
        )
    else:
        verdict, sm_edges, valid_sm_states = verify_with_python(
            axes, invariants, impossible, rules, all_int_points, needs_linear_solver, eval_mode, allow_catchall, max_witnesses, sm_axis
        )

    if strict_disjoint and eval_mode == "disjoint":
        for w in list(verdict["warnings"]):
            if w["kind"] == "SAME_OUTCOME_OVERLAP":
                verdict["defects"].append({
                    "kind": "OVERLAPPING_SAME_OUTCOME",
                    "rules": w["rules"],
                    "outcome": w["outcome"],
                    "message": f"Rules {w['rules'][0]!r} and {w['rules'][1]!r} overlap under --strict-disjoint",
                    "witness": w["witness"],
                })
        verdict["warnings"] = [w for w in verdict["warnings"] if w["kind"] != "SAME_OUTCOME_OVERLAP"]

    check_state_machine_reachability(sm_axis, sm_initials, axes, sm_edges, valid_sm_states, verdict["defects"])

    verdict["status"] = "pass" if not verdict["defects"] else "fail"
    verdict["spec_name"] = spec.get("name", "unnamed")
    verdict["rule_count"] = len(rules)
    verdict["axis_count"] = len(axes)
    return verdict


def format_markdown(result: dict[str, Any]) -> str:
    lines = [
        f"# Case Check: {result['spec_name']} — {result['status'].upper()}",
        "",
        f"- Backend: `{result['backend']}` | Mode: `{result['eval_mode']}` | Axes: `{result['axis_count']}` | Rules: `{result['rule_count']}`",
    ]
    if result["defects"]:
        lines.append(f"- Defects: `{len(result['defects'])}`")
        lines.append("")
        lines.append("## Defects")
        for idx, d in enumerate(result["defects"], 1):
            wit = f" -> `{json.dumps(d['witness'], ensure_ascii=False)}`" if "witness" in d and d["witness"] is not None else ""
            lines.append(f"{idx}. **`{d['kind']}`**: {d['message']}{wit}")
    else:
        lines.append("")
        lines.append("## Representative Test Vectors")
        for v in result["test_vectors"]:
            ns = f" (next_state=`{v['next_state']}`)" if "next_state" in v else ""
            lines.append(f"- `{v['rule']}`: `{json.dumps(v['input'], ensure_ascii=False)}` -> `{v['outcome']}`{ns}")
    if result["warnings"]:
        lines.append("")
        lines.append("## Notes")
        for w in result["warnings"]:
            lines.append(f"- `{w['kind']}` on `{w['rules']}`: `{json.dumps(w['witness'], ensure_ascii=False)}`")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="caseCheck.py",
        description="Verify tabular case completeness, disjointness/shadowing, and boundary witnesses.",
    )
    parser.add_argument("spec_path", help="Path to JSON specification file, or '-' to read stdin")
    parser.add_argument("--backend", choices=("auto", "python", "z3"), default="auto", help="Verification solver backend")
    parser.add_argument("--allow-catchall", action="store_true", help="Permit catch-all/tautology rules covering 100%% of valid inputs")
    parser.add_argument("--strict-disjoint", action="store_true", help="Treat overlapping rules with identical outcomes as defects")
    parser.add_argument("--max-witnesses", type=int, default=5, help="Max uncovered-case witnesses to enumerate (default: 5)")
    parser.add_argument("--format", choices=("json", "markdown"), default="json", help="Output format (default: json)")
    args = parser.parse_args(argv)

    try:
        if args.max_witnesses < 1 or args.max_witnesses > 50:
            raise SpecCompileError("--max-witnesses must be between 1 and 50")
        try:
            if args.spec_path == "-":
                raw_text = sys.stdin.read()
            else:
                p = Path(args.spec_path)
                if not p.is_file():
                    raise SpecCompileError(f"Spec file not found: {args.spec_path}")
                raw_text = p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise SpecCompileError(f"Failed to read spec input: {exc}") from exc
        try:
            spec = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            raise SpecCompileError(f"Invalid JSON at line {exc.lineno} col {exc.colno}: {exc.msg}") from exc

        result = run_spec(
            spec,
            backend_pref=args.backend,
            allow_catchall=args.allow_catchall,
            strict_disjoint=args.strict_disjoint,
            max_witnesses=args.max_witnesses,
        )
    except SpecCompileError as exc:
        err_payload = {"status": "error", "error": str(exc)}
        if args.format == "json":
            print(json.dumps(err_payload, ensure_ascii=False, indent=2))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if args.format == "json":
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(format_markdown(result))
    return 0 if result["status"] == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())

#!/bin/bash
# PSM Worktree Management

# Run git without inherited repository-override environment variables
psm_git() {
    env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_COMMON_DIR -u GIT_PREFIX git "$@"
}

# Resolve the best base ref for comparing a worktree branch without mutating refs.
# Prefers origin/<base> unless local <base> has advanced ahead of origin/<base>.
# Usage: psm_resolve_base_ref <worktree_path> [base_branch]
psm_resolve_base_ref() {
    local worktree_path="$1"
    local base_branch="${2:-main}"

    if [[ -z "$base_branch" ]]; then
        base_branch="main"
    fi

    local has_origin="false"
    local has_local="false"
    if psm_git -C "$worktree_path" rev-parse --verify --quiet "refs/remotes/origin/${base_branch}^{commit}" >/dev/null 2>&1; then
        has_origin="true"
    fi
    if psm_git -C "$worktree_path" rev-parse --verify --quiet "refs/heads/${base_branch}^{commit}" >/dev/null 2>&1; then
        has_local="true"
    fi

    if [[ "$has_origin" == "true" && "$has_local" == "true" ]]; then
        if psm_git -C "$worktree_path" merge-base --is-ancestor "refs/remotes/origin/${base_branch}" "refs/heads/${base_branch}" >/dev/null 2>&1; then
            echo "${base_branch}"
            return 0
        fi
        echo "origin/${base_branch}"
        return 0
    elif [[ "$has_origin" == "true" ]]; then
        echo "origin/${base_branch}"
        return 0
    elif [[ "$has_local" == "true" ]]; then
        echo "${base_branch}"
        return 0
    elif psm_git -C "$worktree_path" rev-parse --verify --quiet "${base_branch}^{commit}" >/dev/null 2>&1; then
        echo "${base_branch}"
        return 0
    fi

    return 1
}

# Count unpublished/unmerged commits on worktree HEAD relative to base_branch.
# Outputs: <ahead>|<behind>|<resolved_base_ref>
# Usage: psm_worktree_ahead_behind <worktree_path> [base_branch]
psm_worktree_ahead_behind() {
    local worktree_path="$1"
    local base_branch="${2:-main}"

    if [[ ! -d "$worktree_path/.git" && ! -f "$worktree_path/.git" ]]; then
        return 1
    fi

    local base_ref
    base_ref=$(psm_resolve_base_ref "$worktree_path" "$base_branch") || return 1

    local counts behind ahead
    counts=$(psm_git -C "$worktree_path" rev-list --left-right --count "${base_ref}...HEAD" 2>/dev/null) || return 1
    read -r behind ahead <<< "$counts"
    if [[ ! "$ahead" =~ ^[0-9]+$ || ! "$behind" =~ ^[0-9]+$ ]]; then
        return 1
    fi

    echo "${ahead}|${behind}|${base_ref}"
    return 0
}

# Read-only merge conflict preview against base_branch without touching index or working tree.
# Uses `git merge-tree --write-tree` (Git >= 2.38) with graceful fallback on older Git.
# Outputs:
#   clean|<base_ref>|
#   conflict|<base_ref>|<comma-separated-files>
#   fallback_clean|<base_ref>|<note>
#   fallback_conflict|<base_ref>|<note>
#   unavailable|<base_ref>|<note>
# Usage: psm_preview_merge_conflicts <worktree_path> [base_branch]
psm_preview_merge_conflicts() {
    local worktree_path="$1"
    local base_branch="${2:-main}"

    if [[ ! -d "$worktree_path/.git" && ! -f "$worktree_path/.git" ]]; then
        return 1
    fi

    local base_ref
    base_ref=$(psm_resolve_base_ref "$worktree_path" "$base_branch") || {
        echo "unavailable|${base_branch}|base ref not found"
        return 0
    }

    local mt_out mt_err_file mt_rc
    mt_err_file=$(mktemp)
    mt_out=$(psm_git -C "$worktree_path" merge-tree --write-tree "$base_ref" HEAD 2>"$mt_err_file")
    mt_rc=$?
    local mt_err
    mt_err=$(cat "$mt_err_file" 2>/dev/null || true)
    rm -f "$mt_err_file"

    if [[ $mt_rc -eq 0 ]]; then
        echo "clean|${base_ref}|"
        return 0
    fi

    # Exit 1 with tree OID on line 1 indicates a real merge conflict in Git >= 2.38.
    local first_line
    first_line=$(printf '%s\n' "$mt_out" | head -n 1)
    if [[ $mt_rc -eq 1 && "$first_line" =~ ^[0-9a-f]{40,64}$ ]]; then
        local files
        files=$(printf '%s\n' "$mt_out" | tail -n +2 | awk '
            NF == 0 { exit }
            /^[0-9]+ [0-9a-f]+ [123]\t/ {
                sub(/^[0-9]+ [0-9a-f]+ [123]\t/, "")
                if (!seen[$0]++) {
                    list = (list == "" ? $0 : list ", " $0)
                }
            }
            END { print list }
        ')
        echo "conflict|${base_ref}|${files}"
        return 0
    fi

    # Graceful fallback when Git < 2.38 does not support `merge-tree --write-tree`.
    local merge_base legacy_out
    merge_base=$(psm_git -C "$worktree_path" merge-base "$base_ref" HEAD 2>/dev/null || true)
    if [[ -n "$merge_base" ]]; then
        if legacy_out=$(psm_git -C "$worktree_path" merge-tree "$merge_base" "$base_ref" HEAD 2>/dev/null); then
            if printf '%s\n' "$legacy_out" | grep -Eq '^(<<<<<<<|=======|>>>>>>>)|\+<<<<<<<|changed in both'; then
                echo "fallback_conflict|${base_ref}|git merge-tree --write-tree unavailable (Git < 2.38); legacy merge-tree detected conflict"
                return 0
            fi
            echo "fallback_clean|${base_ref}|git merge-tree --write-tree unavailable (Git < 2.38); legacy merge-tree clean"
            return 0
        fi
    fi

    local reason="git merge-tree --write-tree unavailable (requires Git >= 2.38)"
    if [[ -n "$mt_err" ]] && ! printf '%s' "$mt_err" | grep -Eiq 'unknown option|usage:|write-tree'; then
        reason="merge preview unavailable"
    fi
    echo "unavailable|${base_ref}|${reason}"
    return 0
}

# Create a worktree for PR review
# Usage: psm_create_pr_worktree <local_repo> <alias> <pr_number> <pr_branch>
psm_create_pr_worktree() {
    local local_repo="$1"
    local alias="$2"
    local pr_number="$3"
    local pr_branch="$4"

    local worktree_root=$(psm_get_worktree_root)
    local worktree_path="${worktree_root}/${alias}/pr-${pr_number}"

    # Check if worktree already exists
    if [[ -d "$worktree_path" ]]; then
        echo "exists|$worktree_path"
        return 1
    fi

    # Ensure parent directory exists
    mkdir -p "${worktree_root}/${alias}"

    # Fetch the PR branch
    psm_git -C "$local_repo" fetch origin "pull/${pr_number}/head:psm-pr-${pr_number}-review" >/dev/null 2>&1 || {
        echo "error|Failed to fetch PR #${pr_number}"
        return 1
    }

    # Create isolated worktree (never symlink node_modules/.venv/target across worktrees)
    psm_git -C "$local_repo" worktree add "$worktree_path" "psm-pr-${pr_number}-review" >/dev/null 2>&1 || {
        echo "error|Failed to create worktree"
        return 1
    }

    echo "created|$worktree_path"
    return 0
}

# Create a worktree for issue fix
# Usage: psm_create_issue_worktree <local_repo> <alias> <issue_number> <slug> <base_branch>
psm_create_issue_worktree() {
    local local_repo="$1"
    local alias="$2"
    local issue_number="$3"
    local slug="$4"
    local base_branch="${5:-main}"

    local worktree_root=$(psm_get_worktree_root)
    local worktree_path="${worktree_root}/${alias}/issue-${issue_number}"
    local branch_name="fix/${issue_number}${slug:+-${slug}}"

    # Check if worktree already exists
    if [[ -d "$worktree_path" ]]; then
        echo "exists|$worktree_path|$branch_name"
        return 1
    fi

    mkdir -p "${worktree_root}/${alias}"

    # Fetch latest from origin
    psm_git -C "$local_repo" fetch origin "$base_branch" >/dev/null 2>&1 || {
        echo "error|Failed to fetch $base_branch"
        return 1
    }

    # Create and checkout new branch
    psm_git -C "$local_repo" branch "$branch_name" "origin/$base_branch" >/dev/null 2>&1 || {
        # Branch might already exist
        true
    }

    # Create isolated worktree (never symlink node_modules/.venv/target across worktrees)
    psm_git -C "$local_repo" worktree add "$worktree_path" "$branch_name" >/dev/null 2>&1 || {
        echo "error|Failed to create worktree"
        return 1
    }

    echo "created|$worktree_path|$branch_name"
    return 0
}

# Create a worktree for feature development
# Usage: psm_create_feature_worktree <local_repo> <alias> <feature_name> <base_branch>
psm_create_feature_worktree() {
    local local_repo="$1"
    local alias="$2"
    local feature_name="$3"
    local base_branch="${4:-main}"

    local worktree_root=$(psm_get_worktree_root)
    local safe_name=$(psm_sanitize "$feature_name")
    if [[ -z "$safe_name" ]]; then
        log_error "Feature name must contain at least one ASCII alphanumeric character" 2>/dev/null || echo "Feature name must contain at least one ASCII alphanumeric character" >&2
        echo "error|Invalid feature name"
        return 1
    fi
    local worktree_path="${worktree_root}/${alias}/feat-${safe_name}"
    local branch_name="feature/${safe_name}"

    # Check if worktree already exists
    if [[ -d "$worktree_path" ]]; then
        echo "exists|$worktree_path|$branch_name"
        return 1
    fi

    mkdir -p "${worktree_root}/${alias}"

    # Fetch latest
    psm_git -C "$local_repo" fetch origin "$base_branch" >/dev/null 2>&1 || {
        echo "error|Failed to fetch $base_branch"
        return 1
    }

    # Create branch
    psm_git -C "$local_repo" branch "$branch_name" "origin/$base_branch" >/dev/null 2>&1 || true

    # Create isolated worktree (never symlink node_modules/.venv/target across worktrees)
    psm_git -C "$local_repo" worktree add "$worktree_path" "$branch_name" >/dev/null 2>&1 || {
        echo "error|Failed to create worktree"
        return 1
    }

    echo "created|$worktree_path|$branch_name"
    return 0
}

# Return 0 if a worktree has uncommitted or untracked changes, 1 if clean.
# Usage: psm_worktree_is_dirty <worktree_path>
psm_worktree_is_dirty() {
    local worktree_path="$1"
    if [[ ! -d "$worktree_path" ]]; then
        return 1
    fi
    if [[ -d "$worktree_path/.git" || -f "$worktree_path/.git" ]]; then
        [[ -n $(psm_git -C "$worktree_path" status --porcelain 2>/dev/null) ]]
        return $?
    fi
    return 1
}

# Inspect whether a worktree is safe to remove without --force.
# Usage: psm_check_worktree_removable <worktree_path> [force] [base_branch]
psm_check_worktree_removable() {
    local worktree_path="$1"
    local force="${2:-false}"
    local base_branch="${3:-main}"

    if [[ ! -d "$worktree_path" ]]; then
        echo "not_found|$worktree_path"
        return 0
    fi

    if [[ "$force" != "true" ]] && { [[ -d "$worktree_path/.git" ]] || [[ -f "$worktree_path/.git" ]]; }; then
        if psm_worktree_is_dirty "$worktree_path"; then
            echo "dirty|$worktree_path"
            return 1
        fi

        local ab_info ahead behind base_ref
        if ab_info=$(psm_worktree_ahead_behind "$worktree_path" "$base_branch"); then
            IFS='|' read -r ahead behind base_ref <<< "$ab_info"
            if [[ "$ahead" -gt 0 ]]; then
                echo "ahead|$worktree_path|$ahead|$base_ref"
                return 1
            fi
        fi
    fi

    echo "clean|$worktree_path"
    return 0
}

# Remove a worktree
# Usage: psm_remove_worktree <local_repo> <worktree_path> [force] [base_branch]
psm_remove_worktree() {
    local local_repo="$1"
    local worktree_path="$2"
    local force="${3:-false}"
    local base_branch="${4:-main}"

    if [[ ! -d "$worktree_path" ]]; then
        echo "not_found|$worktree_path"
        return 1
    fi

    local check_result check_status
    check_result=$(psm_check_worktree_removable "$worktree_path" "$force" "$base_branch" || true)
    IFS='|' read -r check_status _ <<< "$check_result"
    if [[ "$check_status" == "dirty" || "$check_status" == "ahead" ]]; then
        echo "$check_result"
        return 1
    fi

    psm_git -C "$local_repo" worktree remove "$worktree_path" --force >/dev/null 2>&1 || rm -rf "$worktree_path"

    echo "removed|$worktree_path"
    return 0
}

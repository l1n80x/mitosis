#!/bin/bash
# Project Session Manager (PSM) - Main Script
# Usage: psm.sh <command> [args...]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Source library files
source "$SCRIPT_DIR/lib/config.sh"
source "$SCRIPT_DIR/lib/parse.sh"
source "$SCRIPT_DIR/lib/worktree.sh"
source "$SCRIPT_DIR/lib/tmux.sh"
source "$SCRIPT_DIR/lib/session.sh"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Logging
log_info() { echo -e "${BLUE}[PSM]${NC} $*"; }
log_success() { echo -e "${GREEN}[PSM]${NC} $*"; }
log_warn() { echo -e "${YELLOW}[PSM]${NC} $*"; }
log_error() { echo -e "${RED}[PSM]${NC} $*" >&2; }

# Check dependencies
check_dependencies() {
    local missing=()

    if ! command -v git &> /dev/null; then
        missing+=("git")
    fi

    if ! command -v jq &> /dev/null; then
        missing+=("jq")
    fi

    if ! command -v gh &> /dev/null; then
        missing+=("gh (GitHub CLI)")
    fi

    if [[ ${#missing[@]} -gt 0 ]]; then
        log_error "Missing required dependencies: ${missing[*]}"
        log_info "Install with:"
        log_info "  Ubuntu/Debian: sudo apt install git jq gh"
        log_info "  macOS: brew install git jq gh"
        exit 1
    fi

    # tmux is optional but warn if missing
    if ! command -v tmux &> /dev/null; then
        log_warn "tmux not found. Sessions will be created without tmux."
    fi
}

# Print usage
usage() {
    cat << 'EOF'
Project Session Manager (PSM) - Isolated dev environments

Usage: psm <command> [args...]

Commands:
  review <ref> [--no-claude] [--no-tmux]
                                   Create PR review session
  fix <ref> [--no-claude] [--no-tmux]
                                   Create issue fix session
  feature <proj> <name> [--no-claude] [--no-tmux]
                                   Create feature development session
  list [project]                   List active sessions
  attach <session>                 Attach to existing session
  kill <session> [--force] [--dry-run]
                                   Kill and cleanup session
  cleanup [--force] [--dry-run]    Clean merged PRs and closed issues
  status                           Show current session info

Reference formats:
  app#123               Project alias + number
  owner/repo#123        Full GitHub reference
  https://...           GitHub URL
  #123                  Number only (uses current repo)

Examples:
  psm review app#123
  psm fix your-org/your-repo#42
  psm feature app add-webhooks
  psm list
  psm attach app:pr-123
  psm kill app:pr-123
  psm cleanup
EOF
}

# Command: review
cmd_review() {
    local ref=""
    local no_claude="false"
    local no_tmux="false"
    local flag_no_claude="false"
    local flag_no_tmux="false"
    local pos=0
    local arg
    for arg in "$@"; do
        case "$arg" in
            -h|--help)
                usage
                return 0
                ;;
            --no-claude)
                flag_no_claude="true"
                no_claude="true"
                ;;
            --no-tmux)
                flag_no_tmux="true"
                no_tmux="true"
                ;;
            -*)
                log_error "Unknown option: $arg"
                return 1
                ;;
            *)
                pos=$((pos + 1))
                if [[ $pos -eq 1 ]]; then
                    ref="$arg"
                elif [[ $pos -eq 2 ]]; then
                    if [[ "$arg" != "true" && "$arg" != "false" ]]; then
                        log_error "Invalid boolean argument for no_claude: $arg"
                        return 1
                    fi
                    no_claude="$arg"
                elif [[ $pos -eq 3 ]]; then
                    if [[ "$arg" != "true" && "$arg" != "false" ]]; then
                        log_error "Invalid boolean argument for no_tmux: $arg"
                        return 1
                    fi
                    no_tmux="$arg"
                else
                    log_error "Unexpected argument: $arg"
                    return 1
                fi
                ;;
        esac
    done

    if [[ "$flag_no_claude" == "true" ]]; then
        no_claude="true"
    fi
    if [[ "$flag_no_tmux" == "true" ]]; then
        no_tmux="true"
    fi

    if [[ -z "$ref" ]]; then
        log_error "Usage: psm review <ref> [--no-claude] [--no-tmux]"
        return 1
    fi

    log_info "Parsing reference: $ref"

    # Parse reference
    local parsed
    parsed=$(psm_parse_ref "$ref" || true)
    if [[ -z "$parsed" ]] || [[ "$parsed" == error* ]]; then
        log_error "Failed to parse reference: $ref"
        return 1
    fi

    IFS='|' read -r type alias repo pr_number local_path base <<< "$parsed"

    if [[ -z "$repo" ]]; then
        log_error "Could not determine repository"
        return 1
    fi

    log_info "Fetching PR #${pr_number} from ${repo}..."

    # Fetch PR info
    local pr_info
    pr_info=$(gh pr view "$pr_number" --repo "$repo" --json number,title,author,headRefName,baseRefName,body,url 2>/dev/null) || {
        log_error "Failed to fetch PR #${pr_number}. Check if the PR exists and you have access."
        return 1
    }

    local pr_title=$(echo "$pr_info" | jq -r '.title')
    local pr_author=$(echo "$pr_info" | jq -r '.author.login')
    local head_branch=$(echo "$pr_info" | jq -r '.headRefName')
    local base_branch=$(echo "$pr_info" | jq -r '.baseRefName')
    local pr_url=$(echo "$pr_info" | jq -r '.url')

    log_info "PR: #${pr_number} - ${pr_title}"
    log_info "Author: @${pr_author}"
    log_info "Branch: ${head_branch} -> ${base_branch}"

    # Determine alias if not set
    if [[ -z "$alias" ]]; then
        alias=$(echo "$repo" | tr '/' '-')
    fi

    # Determine local path
    if [[ -z "$local_path" || ! -d "$local_path" ]]; then
        # Clone if needed
        local_path="${HOME}/Workspace/$(basename "$repo")"
        if [[ ! -d "$local_path" ]]; then
            log_info "Cloning repository to $local_path..."
            git clone "https://github.com/${repo}.git" "$local_path" || {
                log_error "Failed to clone repository"
                return 1
            }
        fi
    fi

    local session_name="psm:${alias}:pr-${pr_number}"
    local session_id="${alias}:pr-${pr_number}"

    # Create worktree
    log_info "Creating worktree..."
    local worktree_result
    worktree_result=$(psm_create_pr_worktree "$local_path" "$alias" "$pr_number" "$head_branch" || true)

    local worktree_status
    local worktree_path
    IFS='|' read -r worktree_status worktree_path <<< "$worktree_result"

    if [[ "$worktree_status" == "exists" ]]; then
        log_warn "Worktree already exists at $worktree_path"
        if [[ "$no_tmux" != "true" ]] && psm_tmux_session_exists "$session_name"; then
            log_info "Use 'psm attach ${session_id}' to attach"
        fi
        return 0
    elif [[ "$worktree_status" == "error" ]]; then
        log_error "Failed to create worktree: $worktree_path"
        return 1
    fi

    log_success "Worktree created at $worktree_path"

    # Create tmux session
    local tmux_active="false"
    if [[ "$no_tmux" != "true" ]] && psm_has_tmux; then
        log_info "Creating tmux session..."
        local tmux_result
        tmux_result=$(psm_create_tmux_session "$session_name" "$worktree_path" || true)

        local tmux_status
        IFS='|' read -r tmux_status _ <<< "$tmux_result"

        if [[ "$tmux_status" == "error" ]]; then
            log_warn "Could not create tmux session. Continuing without tmux."
        elif [[ "$tmux_status" == "exists" ]]; then
            tmux_active="true"
            log_warn "Tmux session already exists"
        elif [[ "$tmux_status" == "created" ]]; then
            tmux_active="true"
            log_success "Tmux session created: $session_name"

            # Launch Claude Code
            if [[ "$no_claude" != "true" ]]; then
                log_info "Launching Claude Code..."
                psm_launch_claude "$session_name" || true
            fi
        fi
    fi

    # Create session metadata
    local metadata
    metadata=$(jq -n \
        --arg repo "$repo" \
        --argjson num "$pr_number" \
        --arg title "$pr_title" \
        --arg author "$pr_author" \
        --arg url "$pr_url" \
        '{repo: $repo, pr_number: $num, pr_title: $title, pr_author: $author, pr_url: $url}')

    # Add to registry
    psm_add_session "$session_id" "review" "$alias" "pr-${pr_number}" "$head_branch" "$base_branch" "$session_name" "$worktree_path" "$local_path" "$metadata"

    # Output summary
    echo ""
    log_success "Session ready!"
    echo ""
    echo "  ID:       $session_id"
    echo "  Type:     review"
    echo "  PR:       #${pr_number} - ${pr_title}"
    echo "  Worktree: $worktree_path"
    if [[ "$tmux_active" == "true" ]]; then
        echo "  Tmux:     $session_name"
    else
        echo "  Tmux:     none"
    fi
    echo ""
    echo "Commands:"
    if [[ "$tmux_active" == "true" ]]; then
        echo "  Attach:   psm attach $session_id"
    fi
    echo "  Kill:     psm kill $session_id"
    echo "  Cleanup:  psm cleanup"
    echo ""
}

# Command: fix
cmd_fix() {
    local ref=""
    local no_claude="false"
    local no_tmux="false"
    local flag_no_claude="false"
    local flag_no_tmux="false"
    local pos=0
    local arg
    for arg in "$@"; do
        case "$arg" in
            -h|--help)
                usage
                return 0
                ;;
            --no-claude)
                flag_no_claude="true"
                no_claude="true"
                ;;
            --no-tmux)
                flag_no_tmux="true"
                no_tmux="true"
                ;;
            -*)
                log_error "Unknown option: $arg"
                return 1
                ;;
            *)
                pos=$((pos + 1))
                if [[ $pos -eq 1 ]]; then
                    ref="$arg"
                elif [[ $pos -eq 2 ]]; then
                    if [[ "$arg" != "true" && "$arg" != "false" ]]; then
                        log_error "Invalid boolean argument for no_claude: $arg"
                        return 1
                    fi
                    no_claude="$arg"
                elif [[ $pos -eq 3 ]]; then
                    if [[ "$arg" != "true" && "$arg" != "false" ]]; then
                        log_error "Invalid boolean argument for no_tmux: $arg"
                        return 1
                    fi
                    no_tmux="$arg"
                else
                    log_error "Unexpected argument: $arg"
                    return 1
                fi
                ;;
        esac
    done

    if [[ "$flag_no_claude" == "true" ]]; then
        no_claude="true"
    fi
    if [[ "$flag_no_tmux" == "true" ]]; then
        no_tmux="true"
    fi

    if [[ -z "$ref" ]]; then
        log_error "Usage: psm fix <ref> [--no-claude] [--no-tmux]"
        return 1
    fi

    log_info "Parsing reference: $ref"

    local parsed
    parsed=$(psm_parse_ref "$ref" || true)
    if [[ -z "$parsed" ]] || [[ "$parsed" == error* ]]; then
        log_error "Failed to parse reference: $ref"
        return 1
    fi

    IFS='|' read -r type alias repo issue_number local_path base <<< "$parsed"

    if [[ -z "$repo" ]]; then
        log_error "Could not determine repository"
        return 1
    fi

    log_info "Fetching issue #${issue_number} from ${repo}..."

    # Fetch issue info
    local issue_info
    issue_info=$(gh issue view "$issue_number" --repo "$repo" --json number,title,body,labels,url 2>/dev/null) || {
        log_error "Failed to fetch issue #${issue_number}"
        return 1
    }

    local issue_title=$(echo "$issue_info" | jq -r '.title')
    local issue_url=$(echo "$issue_info" | jq -r '.url')
    local slug=$(psm_slugify "$issue_title" 20)

    log_info "Issue: #${issue_number} - ${issue_title}"

    # Determine alias
    if [[ -z "$alias" ]]; then
        alias=$(echo "$repo" | tr '/' '-')
    fi

    # Determine local path
    if [[ -z "$local_path" || ! -d "$local_path" ]]; then
        local_path="${HOME}/Workspace/$(basename "$repo")"
        if [[ ! -d "$local_path" ]]; then
            log_info "Cloning repository..."
            git clone "https://github.com/${repo}.git" "$local_path" || return 1
        fi
    fi

    local session_name="psm:${alias}:issue-${issue_number}"
    local session_id="${alias}:issue-${issue_number}"

    # Create worktree
    log_info "Creating worktree and branch..."
    local worktree_result
    worktree_result=$(psm_create_issue_worktree "$local_path" "$alias" "$issue_number" "$slug" "$base" || true)

    local worktree_status worktree_path branch_name
    IFS='|' read -r worktree_status worktree_path branch_name <<< "$worktree_result"

    if [[ "$worktree_status" == "exists" ]]; then
        log_warn "Worktree already exists at $worktree_path"
        if [[ "$no_tmux" != "true" ]] && psm_tmux_session_exists "$session_name"; then
            log_info "Use 'psm attach ${session_id}' to attach"
        fi
        return 0
    elif [[ "$worktree_status" == "error" ]]; then
        log_error "Failed to create worktree: $worktree_path"
        return 1
    fi

    log_success "Worktree created at $worktree_path"
    log_info "Branch: $branch_name"

    # Create tmux session
    local tmux_active="false"
    if [[ "$no_tmux" != "true" ]] && psm_has_tmux; then
        log_info "Creating tmux session..."
        local tmux_result
        tmux_result=$(psm_create_tmux_session "$session_name" "$worktree_path" || true)
        local tmux_status
        IFS='|' read -r tmux_status _ <<< "$tmux_result"
        if [[ "$tmux_status" == "error" ]]; then
            log_warn "Could not create tmux session. Continuing without tmux."
        elif [[ "$tmux_status" == "exists" ]]; then
            tmux_active="true"
            log_warn "Tmux session already exists"
        elif [[ "$tmux_status" == "created" ]]; then
            tmux_active="true"
            log_success "Tmux session created: $session_name"
            if [[ "$no_claude" != "true" ]]; then
                psm_launch_claude "$session_name" || true
            fi
        fi
    fi

    # Create metadata
    local metadata
    metadata=$(jq -n \
        --arg repo "$repo" \
        --argjson num "$issue_number" \
        --arg title "$issue_title" \
        --arg url "$issue_url" \
        '{repo: $repo, issue_number: $num, issue_title: $title, issue_url: $url}')

    psm_add_session "$session_id" "fix" "$alias" "issue-${issue_number}" "$branch_name" "$base" "$session_name" "$worktree_path" "$local_path" "$metadata"

    echo ""
    log_success "Session ready!"
    echo ""
    echo "  ID:       $session_id"
    echo "  Type:     fix"
    echo "  Issue:    #${issue_number} - ${issue_title}"
    echo "  Branch:   $branch_name"
    echo "  Worktree: $worktree_path"
    if [[ "$tmux_active" == "true" ]]; then
        echo "  Tmux:     $session_name"
        echo "  Attach:   psm attach $session_id"
    else
        echo "  Tmux:     none"
    fi
    echo ""
}

# Command: feature
cmd_feature() {
    local project=""
    local feature_name=""
    local no_claude="false"
    local no_tmux="false"
    local flag_no_claude="false"
    local flag_no_tmux="false"
    local pos=0
    local arg
    for arg in "$@"; do
        case "$arg" in
            -h|--help)
                usage
                return 0
                ;;
            --no-claude)
                flag_no_claude="true"
                no_claude="true"
                ;;
            --no-tmux)
                flag_no_tmux="true"
                no_tmux="true"
                ;;
            -*)
                log_error "Unknown option: $arg"
                return 1
                ;;
            *)
                pos=$((pos + 1))
                if [[ $pos -eq 1 ]]; then
                    project="$arg"
                elif [[ $pos -eq 2 ]]; then
                    feature_name="$arg"
                elif [[ $pos -eq 3 ]]; then
                    if [[ "$arg" != "true" && "$arg" != "false" ]]; then
                        log_error "Invalid boolean argument for no_claude: $arg"
                        return 1
                    fi
                    no_claude="$arg"
                elif [[ $pos -eq 4 ]]; then
                    if [[ "$arg" != "true" && "$arg" != "false" ]]; then
                        log_error "Invalid boolean argument for no_tmux: $arg"
                        return 1
                    fi
                    no_tmux="$arg"
                else
                    log_error "Unexpected argument: $arg"
                    return 1
                fi
                ;;
        esac
    done

    if [[ "$flag_no_claude" == "true" ]]; then
        no_claude="true"
    fi
    if [[ "$flag_no_tmux" == "true" ]]; then
        no_tmux="true"
    fi

    if [[ -z "$project" || -z "$feature_name" ]]; then
        log_error "Usage: psm feature <project> <name> [--no-claude] [--no-tmux]"
        return 1
    fi

    local safe_name=$(psm_sanitize "$feature_name")
    if [[ -z "$safe_name" ]]; then
        log_error "Feature name must contain at least one ASCII alphanumeric character"
        return 1
    fi

    log_info "Creating feature session for: $feature_name"

    # Resolve project
    local project_info
    if ! project_info=$(psm_get_project "$project"); then
        log_error "Unknown project: $project"
        return 1
    fi

    IFS='|' read -r repo local_path base <<< "$project_info"

    if [[ ! -d "$local_path" ]]; then
        log_error "Local path not found: $local_path"
        return 1
    fi

    local session_name="psm:${project}:feat-${safe_name}"
    local session_id="${project}:feat-${safe_name}"

    # Create worktree
    log_info "Creating worktree and branch..."
    local worktree_result
    worktree_result=$(psm_create_feature_worktree "$local_path" "$project" "$feature_name" "$base" || true)

    local worktree_status worktree_path branch_name
    IFS='|' read -r worktree_status worktree_path branch_name <<< "$worktree_result"

    if [[ "$worktree_status" == "exists" ]]; then
        log_warn "Worktree already exists at $worktree_path"
        if [[ "$no_tmux" != "true" ]] && psm_tmux_session_exists "$session_name"; then
            log_info "Use 'psm attach ${session_id}' to attach"
        fi
        return 0
    elif [[ "$worktree_status" == "error" ]]; then
        log_error "Failed to create worktree"
        return 1
    fi

    log_success "Worktree created at $worktree_path"

    local tmux_active="false"
    if [[ "${no_tmux:-false}" != "true" ]] && psm_has_tmux; then
        local tmux_result
        tmux_result=$(psm_create_tmux_session "$session_name" "$worktree_path" || true)
        local tmux_status
        IFS='|' read -r tmux_status _ <<< "$tmux_result"
        if [[ "$tmux_status" == "created" ]]; then
            tmux_active="true"
            if [[ "${no_claude:-false}" != "true" ]]; then
                psm_launch_claude "$session_name" || true
            fi
        elif [[ "$tmux_status" == "exists" ]]; then
            tmux_active="true"
        elif [[ "$tmux_status" == "error" ]]; then
            log_warn "Could not create tmux session. Continuing without tmux."
        fi
    fi

    psm_add_session "$session_id" "feature" "$project" "feat-${safe_name}" "$branch_name" "$base" "$session_name" "$worktree_path" "$local_path" "{}"

    echo ""
    log_success "Session ready!"
    echo ""
    echo "  ID:       $session_id"
    echo "  Type:     feature"
    echo "  Branch:   $branch_name"
    echo "  Worktree: $worktree_path"
    if [[ "$tmux_active" == "true" ]]; then
        echo "  Tmux:     $session_name"
        echo "  Attach:   psm attach $session_id"
    else
        echo "  Tmux:     none"
    fi
    echo ""
}

# Command: list
cmd_list() {
    local project="${1:-}"

    echo ""
    echo "Active PSM Sessions:"
    echo ""
    printf "%-25s | %-8s | %-10s | %s\n" "ID" "Type" "State" "Worktree"
    printf "%-25s-+-%-8s-+-%-10s-+-%s\n" "-------------------------" "--------" "----------" "----------------------------------------"

    psm_list_sessions "$project" | while IFS='|' read -r id type state worktree; do
        # Check if tmux session exists; preserve explicit salvage state even without tmux
        local tmux_state="detached"
        if [[ "$state" == "salvage" ]]; then
            tmux_state="salvage"
        elif psm_tmux_session_exists "psm:${id}"; then
            tmux_state="$state"
        else
            tmux_state="no-tmux"
        fi

        printf "%-25s | %-8s | %-10s | %s\n" "$id" "$type" "$tmux_state" "$worktree"
    done

    echo ""
}

# Command: attach
cmd_attach() {
    local session_id="$1"
    local session_name="psm:${session_id}"

    local sid
    if ! sid=$(psm_tmux_session_id "$session_name"); then
        log_error "Session not found: $session_name"
        log_info "Use 'psm list' to see available sessions"
        return 1
    fi

    echo "Attaching to $session_name..."
    echo "Run: tmux attach -t \"$sid\"  # ($session_name)"
}

# Command: kill
cmd_kill() {
    local session_id=""
    local force="false"
    local dry_run="false"
    local arg
    for arg in "$@"; do
        case "$arg" in
            -h|--help)
                usage
                return 0
                ;;
            --force|true)
                force="true"
                ;;
            --dry-run)
                dry_run="true"
                ;;
            false|"")
                ;;
            -*)
                log_error "Unknown option: $arg"
                return 1
                ;;
            *)
                if [[ -z "$session_id" ]]; then
                    session_id="$arg"
                else
                    log_error "Unexpected argument: $arg"
                    return 1
                fi
                ;;
        esac
    done

    if [[ -z "$session_id" ]]; then
        log_error "Usage: psm kill <session> [--force] [--dry-run]"
        return 1
    fi

    log_info "Killing session: $session_id"

    # Get session info
    local session_json
    session_json=$(psm_get_session "$session_id")
    if [[ -z "$session_json" ]]; then
        log_error "Session not found in registry: $session_id"
        return 1
    fi

    local tmux_name=$(echo "$session_json" | jq -r '.tmux')
    local worktree_path=$(echo "$session_json" | jq -r '.worktree')
    local source_repo=$(echo "$session_json" | jq -r '.source_repo')
    local base_branch=$(echo "$session_json" | jq -r '.base // "main"')

    if [[ "$dry_run" == "true" ]]; then
        local dry_check dry_status dry_ahead dry_base
        dry_check=$(psm_check_worktree_removable "$worktree_path" "$force" "$base_branch" || true)
        IFS='|' read -r dry_status _ dry_ahead dry_base <<< "$dry_check"
        if [[ "$dry_status" == "dirty" ]]; then
            log_error "Worktree has uncommitted changes: $worktree_path (use --force to override)"
            return 1
        elif [[ "$dry_status" == "ahead" ]]; then
            log_error "Worktree has ${dry_ahead} unmerged commit(s) ahead of ${dry_base}: $worktree_path (use --force to override)"
            return 1
        fi
        log_info "[DRY-RUN] Would remove worktree: $worktree_path, kill tmux: $tmux_name, and remove session: $session_id"
        return 0
    fi

    # Remove worktree first so dirty or ahead worktrees abort before killing tmux or removing registry
    local remove_result remove_status ahead_count resolved_base
    remove_result=$(psm_remove_worktree "$source_repo" "$worktree_path" "$force" "$base_branch" || true)
    IFS='|' read -r remove_status _ ahead_count resolved_base <<< "$remove_result"

    if [[ "$remove_status" == "dirty" ]]; then
        log_error "Worktree has uncommitted changes: $worktree_path (use --force to override)"
        return 1
    elif [[ "$remove_status" == "ahead" ]]; then
        log_error "Worktree has ${ahead_count} unmerged commit(s) ahead of ${resolved_base}: $worktree_path (use --force to override)"
        return 1
    fi

    if [[ "$remove_status" == "removed" ]]; then
        log_info "Removed worktree: $worktree_path"
    elif [[ "$remove_status" == "not_found" ]]; then
        log_warn "Worktree not found: $worktree_path"
    fi

    # Kill tmux
    psm_kill_tmux_session "$tmux_name" || true
    log_info "Killed tmux session: $tmux_name"

    # Remove from registry
    psm_remove_session "$session_id"
    log_info "Removed from registry"

    log_success "Session killed: $session_id"
}

# Command: cleanup
cmd_cleanup() {
    local force="false"
    local dry_run="false"
    local arg
    for arg in "$@"; do
        case "$arg" in
            -h|--help)
                usage
                return 0
                ;;
            --force|true)
                force="true"
                ;;
            --dry-run)
                dry_run="true"
                ;;
            false|"")
                ;;
            -*)
                log_error "Unknown option: $arg"
                return 1
                ;;
            *)
                log_error "Unexpected argument: $arg"
                return 1
                ;;
        esac
    done

    local kill_flags=()
    [[ "$force" == "true" ]] && kill_flags+=("--force")
    [[ "$dry_run" == "true" ]] && kill_flags+=("--dry-run")

    log_info "Starting cleanup..."

    local cleaned=0
    local salvage_count=0

    # Helper: attempt cleanup for a merged/closed session, marking salvage if blocked by ahead > 0 or dirty worktree
    _psm_cleanup_candidate() {
        local candidate_id="$1"
        if cmd_kill "$candidate_id" "${kill_flags[@]}"; then
            cleaned=$((cleaned + 1))
            return 0
        fi
        local cand_json cand_wt cand_base cand_check cand_status
        cand_json=$(psm_get_session "$candidate_id")
        cand_wt=$(echo "$cand_json" | jq -r '.worktree // empty')
        cand_base=$(echo "$cand_json" | jq -r '.base // "main"')
        cand_check=$(psm_check_worktree_removable "$cand_wt" "$force" "$cand_base" || true)
        IFS='|' read -r cand_status _ <<< "$cand_check"
        if [[ "$cand_status" == "ahead" || "$cand_status" == "dirty" ]]; then
            salvage_count=$((salvage_count + 1))
            if [[ "$dry_run" == "true" ]]; then
                log_warn "[DRY-RUN] Skipping $candidate_id (would mark salvage: ${cand_status})"
            else
                psm_update_session_state "$candidate_id" "salvage"
                log_warn "Marked $candidate_id as salvage (${cand_status}); inspect before using --force"
            fi
        fi
        return 1
    }

    # Check PR sessions (use process substitution to avoid subshell)
    while IFS='|' read -r id pr_number project meta_repo; do
        if [[ -z "$id" ]]; then continue; fi

        local repo="$meta_repo"
        if [[ -z "$repo" ]]; then
            repo=$(psm_get_project "$project" 2>/dev/null | cut -d'|' -f1 || true)
        fi

        if [[ -n "$repo" && -n "$pr_number" ]]; then
            local pr_state=$(gh pr view "$pr_number" --repo "$repo" --json state 2>/dev/null | jq -r '.state // empty')
            if [[ "$pr_state" == "MERGED" ]]; then
                log_info "PR #${pr_number} is merged - cleaning up $id"
                _psm_cleanup_candidate "$id" || continue
            fi
        fi
    done < <(psm_get_review_sessions)

    # Check issue sessions (use process substitution to avoid subshell)
    while IFS='|' read -r id issue_number project meta_repo; do
        if [[ -z "$id" ]]; then continue; fi

        local repo="$meta_repo"
        if [[ -z "$repo" ]]; then
            repo=$(psm_get_project "$project" 2>/dev/null | cut -d'|' -f1 || true)
        fi

        if [[ -n "$repo" && -n "$issue_number" ]]; then
            local issue_state=$(gh issue view "$issue_number" --repo "$repo" --json closed 2>/dev/null | jq -r '.closed')
            if [[ "$issue_state" == "true" ]]; then
                log_info "Issue #${issue_number} is closed - cleaning up $id"
                _psm_cleanup_candidate "$id" || continue
            fi
        fi
    done < <(psm_get_fix_sessions)

    unset -f _psm_cleanup_candidate

    if [[ $cleaned -eq 0 && $salvage_count -eq 0 ]]; then
        log_success "Cleanup complete - no sessions to clean"
    elif [[ $salvage_count -gt 0 ]]; then
        log_warn "Cleanup complete - removed $cleaned session(s), preserved $salvage_count session(s) for salvage"
    else
        log_success "Cleanup complete - removed $cleaned session(s)"
    fi
}

# Command: status
cmd_status() {
    # Try to detect current session
    local current_session=$(psm_current_tmux_session)
    local session_json=""
    local session_id=""

    if [[ -n "$current_session" && "$current_session" == psm:* ]]; then
        session_id="${current_session#psm:}"
        session_json=$(psm_get_session "$session_id")
    fi

    # Fallback: look up session by current working directory in registry
    if [[ -z "$session_json" ]]; then
        session_json=$(psm_find_session_by_worktree "$(pwd -P)")
        if [[ -z "$session_json" ]]; then
            session_json=$(psm_find_session_by_worktree "$(pwd)")
        fi
        if [[ -n "$session_json" ]]; then
            session_id=$(echo "$session_json" | jq -r '.id')
        fi
    fi

    if [[ -n "$session_json" ]]; then
        local st_worktree=$(echo "$session_json" | jq -r '.worktree')
        local st_base=$(echo "$session_json" | jq -r '.base // "main"')
        local st_state=$(echo "$session_json" | jq -r '.state // "active"')
        echo ""
        echo "Current Session: $session_id"
        echo ""
        echo "  Type:       $(echo "$session_json" | jq -r '.type')"
        echo "  State:      $st_state"
        echo "  Branch:     $(echo "$session_json" | jq -r '.branch')"
        echo "  Base:       $st_base"
        echo "  Worktree:   $st_worktree"
        echo "  Created:    $(echo "$session_json" | jq -r '.created_at')"

        if ! psm_worktree_is_dirty "$st_worktree"; then
            echo "  Working:    clean"
        else
            echo "  Working:    dirty (uncommitted changes)"
        fi

        local ab_info ahead behind resolved_base
        if ab_info=$(psm_worktree_ahead_behind "$st_worktree" "$st_base"); then
            IFS='|' read -r ahead behind resolved_base <<< "$ab_info"
            echo "  Commits:    ${ahead} ahead, ${behind} behind (${resolved_base})"

            local preview_info preview_status preview_base preview_detail
            preview_info=$(psm_preview_merge_conflicts "$st_worktree" "$st_base" || true)
            IFS='|' read -r preview_status preview_base preview_detail <<< "$preview_info"
            case "$preview_status" in
                clean)
                    echo "  Merge:      clean against ${preview_base}"
                    ;;
                conflict)
                    echo "  Merge:      CONFLICT with ${preview_base}${preview_detail:+ (${preview_detail})}"
                    ;;
                fallback_clean|fallback_conflict|unavailable)
                    echo "  Merge:      ${preview_detail}"
                    ;;
            esac
        fi
        echo ""
        return 0
    fi

    log_info "Not in a PSM session"
    log_info "Use 'psm list' to see available sessions"
}

# Main entry point
main() {
    if [[ $# -eq 0 ]]; then
        usage
        exit 0
    fi

    # Check dependencies first
    check_dependencies

    # Initialize PSM
    psm_init

    local cmd="$1"
    shift

    case "$cmd" in
        review|r|pr)
            if [[ $# -lt 1 ]]; then
                log_error "Usage: psm review <ref> [--no-claude] [--no-tmux]"
                exit 1
            fi
            cmd_review "$@"
            ;;
        fix|issue|i)
            if [[ $# -lt 1 ]]; then
                log_error "Usage: psm fix <ref> [--no-claude] [--no-tmux]"
                exit 1
            fi
            cmd_fix "$@"
            ;;
        feature|feat|f)
            if [[ $# -lt 1 ]]; then
                log_error "Usage: psm feature <project> <name> [--no-claude] [--no-tmux]"
                exit 1
            fi
            cmd_feature "$@"
            ;;
        list|ls|l)
            cmd_list "$@"
            ;;
        attach|a)
            if [[ $# -lt 1 ]]; then
                log_error "Usage: psm attach <session>"
                exit 1
            fi
            cmd_attach "$@"
            ;;
        kill|k|rm)
            if [[ $# -lt 1 ]]; then
                log_error "Usage: psm kill <session> [--force] [--dry-run]"
                exit 1
            fi
            cmd_kill "$@"
            ;;
        cleanup|gc|clean)
            cmd_cleanup "$@"
            ;;
        status|st)
            cmd_status
            ;;
        help|-h|--help)
            usage
            ;;
        *)
            log_error "Unknown command: $cmd"
            usage
            exit 1
            ;;
    esac
}

# Run if executed directly
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    main "$@"
fi

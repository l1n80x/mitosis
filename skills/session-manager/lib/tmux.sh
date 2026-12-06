#!/bin/bash
# PSM Tmux Session Management

# Check if tmux is available
psm_has_tmux() {
    command -v tmux &> /dev/null
}

# Resolve tmux session_id (e.g. $0) by literal session name so colon-containing
# names like psm:demo:pr-123 are not split into session:window by tmux -t.
psm_tmux_session_id() {
    local session_name="$1"
    if ! psm_has_tmux; then
        return 1
    fi
    local sid
    sid=$(tmux list-sessions -F "#{session_id}|#{session_name}" 2>/dev/null | awk -F'|' -v name="$session_name" '$2 == name {print $1; exit}')
    if [[ -n "$sid" ]]; then
        echo "$sid"
        return 0
    fi
    return 1
}

# Create a tmux session
# Usage: psm_create_tmux_session <session_name> <working_dir>
psm_create_tmux_session() {
    local session_name="$1"
    local working_dir="$2"

    if ! psm_has_tmux; then
        echo "error|tmux not found"
        return 1
    fi

    # Check if session already exists
    if psm_tmux_session_exists "$session_name"; then
        echo "exists|$session_name"
        return 1
    fi

    # Create detached session
    tmux new-session -d -s "$session_name" -c "$working_dir" 2>/dev/null || {
        echo "error|Failed to create tmux session"
        return 1
    }

    echo "created|$session_name"
    return 0
}

# Launch Claude Code in tmux session
# Usage: psm_launch_claude <session_name>
psm_launch_claude() {
    local session_name="$1"

    local sid
    sid=$(psm_tmux_session_id "$session_name") || {
        echo "error|Session not found: $session_name"
        return 1
    }

    # Send claude command to the session
    tmux send-keys -t "$sid" "claude" Enter

    echo "launched|$session_name"
    return 0
}

# Kill a tmux session
# Usage: psm_kill_tmux_session <session_name>
psm_kill_tmux_session() {
    local session_name="$1"

    local sid
    sid=$(psm_tmux_session_id "$session_name") || {
        echo "not_found|$session_name"
        return 0
    }

    tmux kill-session -t "$sid" 2>/dev/null || {
        echo "error|Failed to kill session"
        return 1
    }

    echo "killed|$session_name"
    return 0
}


# Check if a tmux session exists
# Usage: psm_tmux_session_exists <session_name>
psm_tmux_session_exists() {
    local session_name="$1"
    psm_tmux_session_id "$session_name" >/dev/null 2>&1
}

# Get current tmux session name
psm_current_tmux_session() {
    if [[ -n "${TMUX:-}" ]]; then
        tmux display-message -p "#{session_name}" 2>/dev/null
    fi
}

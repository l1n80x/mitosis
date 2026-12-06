#!/usr/bin/env bash
# Forward the host's JSON stdin unchanged so the shared resolver can select the
# session's mode. Do not duplicate session path/hash rules in shell scripts.
node "$(dirname -- "$0")/mitosis-runtime.js" --statusline

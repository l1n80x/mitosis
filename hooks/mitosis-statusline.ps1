# Let Node inherit the host JSON stdin; pipeline conversion can lose its BOM or
# session_id. The shared runtime owns path resolution and badge formatting.
& node (Join-Path $PSScriptRoot "mitosis-runtime.js") --statusline

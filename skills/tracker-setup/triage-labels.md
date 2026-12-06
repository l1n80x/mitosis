# Triage Labels

The skills speak in terms of two canonical category roles and five canonical
state roles. This file maps those roles to the actual label strings used in this
repo's issue tracker.

| Canonical Mitosis role | Kind | Label in our tracker | Meaning                                  |
| ---------------------- | ---- | -------------------- | ---------------------------------------- |
| `bug`                  | category | `bug`            | Something is broken                      |
| `enhancement`          | category | `enhancement`    | New feature or improvement               |
| `needs-triage`         | state | `needs-triage`      | Maintainer needs to evaluate this issue  |
| `needs-info`           | state | `needs-info`        | Waiting on reporter for more information |
| `ready-for-agent`      | state | `ready-for-agent`   | Fully specified, ready for an AFK agent  |
| `ready-for-human`      | state | `ready-for-human`   | Requires human implementation            |
| `wontfix`              | state | `wontfix`           | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the `ready-for-agent` triage label" or
"apply the category role"), use the corresponding label string from this table.

Edit the `Label in our tracker` column to match whatever vocabulary you actually use.

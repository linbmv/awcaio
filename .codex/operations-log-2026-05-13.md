# Operations Log - 2026-05-13

## Auto-checkin evidence export bundle
- Authorization: user asked to change the frontend export diagnostics JSON button.
- Scope: changed only the auto-checkin diagnostics panel, frontend API wrapper, and panel test; frozen message-sending paths were not edited.
- Behavior: export now fetches a fresh evidence bundle instead of only downloading cached diagnostics/logs.
- Bundle: downloads `auto-checkin-evidence-YYYY-MM-DD.json` with schema `auto-checkin-evidence-bundle/v1`.
- Included data: diagnostics export, auto-checkin audit logs, two-day WhatsApp messages, two-day checkin records, users/card state, contacts binding data, and auto-checkin config.
- Window: selected date plus the previous date; group filter also scopes messages and checkin records.
- Note: appending `.codex/operations-log.md` via apply_patch failed with a write error under the sandbox ACL, so this dated operations log was created inside `.codex/`.

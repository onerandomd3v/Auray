# Coding agent workflow

Codex reads `AGENTS.md` recursively. Project-specific agent definitions live in `.codex/agents/`; project settings in `.codex/config.toml` enable bounded native delegation. Treat repository documentation as the source of current software and engineering guidance. Follow the documentation policy in the root [`AGENTS.md`](../../AGENTS.md).

## Roles

- **Luna (`gpt-6-luna`, high)** owns implementation, relevant checks, diff review, and PR preparation. Luna makes routine engineering decisions and does not change approved product or architecture decisions without authorization.
- **Sol (`gpt-6.1-sol`, high)** provides technical analysis for consequential design, security, concurrency, migration, or payment questions. Sol investigates and recommends; Luna owns implementation and verification.
- Existing `architecture-reviewer`, `security-reviewer`, and `test-reviewer` agents support focused reviews. Routine changes do not need delegation.

Use native delegation only when it materially helps with an architectural, security, concurrency, migration, payment, or difficult unresolved failure question. Do not delegate routine DTOs, validation, straightforward UI changes, tests, or small refactors. Inspect the relevant code, governing requirements, docs, tests and failure output first. If analysis identifies a new product or architecture decision, pause that decision and continue unrelated authorized work.

## Advisory task packet

Give Sol a concise description of the technical question, relevant code and current behavior, approved constraints, approaches considered, observed evidence, and the recommendation needed. Ask for tradeoffs, risks, required verification and any approval dependency. Avoid persistent packet files for routine consultations.

## Review boundaries

Sol's advisory role is not enforced read-only access: custom agents inherit the parent session's filesystem and approval permissions. Keep Sol's work to investigation and recommendations; Luna owns edits. Never expose production credentials or customer data.

The primary session owns final review, validation evidence and PR preparation. Follow root [`AGENTS.md`](../../AGENTS.md) for repository and Git rules. Never merge automatically.

## Starting an implementation session

1. Start Codex in the trusted Auray project and use the configured Luna model and reasoning level when available.
2. Read `.codex/agents/luna.toml`, root `AGENTS.md`, this workflow, the relevant product/architecture/security docs and applicable nested instructions.
3. Implement the authorized objective, run proportionate checks, review the diff and prepare a focused PR when authorized.
4. Consult Sol only when a consequential question meets the escalation criteria above.

## Troubleshooting

- Check `codex --version` and `codex debug models` when a configured model is unavailable.
- Trust the project through the Codex UI only after reviewing its configuration.
- Check `codex features list` and effective agent settings if delegation is unavailable.
- If a requested model is absent or rejected, report the compatibility issue; do not silently substitute a model or edit global user configuration.
- Do not claim that Sol is technically sandboxed read-only.

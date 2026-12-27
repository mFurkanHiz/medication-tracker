# Medication Tracker agent guide

## Starting a session

1. Read the owner's start card in Notion ("Başlangıç Kartı", in Common Documents). It holds the rules shared by every project. If this file disagrees with it, the card wins.
2. Read the Medication Tracker page in Notion: the handover card at the top, the summary, and what is done and next.
3. Only when taking the project over from another session: the history and follow-up subpage, if there is one, and the latest handover note.

## Scope and isolation

- Work only inside this repository unless the user explicitly authorizes another target.
- Do not read or change sibling repositories by default.
- Do not change VPS services, GitHub settings, DNS, or secrets unless the current request explicitly includes that action.
- Keep this project's own Notion records current, as the start card describes. Do not change another project's records.
- Treat `PROJECT.md` and `docs/` as the durable project context. Record material decisions as ADRs.

## V1 execution contract

- For any V1 work, treat `docs/v1-acceptance.md` as the authoritative owner-defined V1 scope and `docs/v1-progress.md` as the resumable execution checkpoint.
- A tag, deploy, green CI run, smoke test, sprint closure, or partial vertical slice does **not** by itself mean V1 is complete.
- Do not move a required V1 criterion to a later release, narrow it, or mark it optional unless the owner explicitly approves that scope change.
- When the owner says `continue` / `kaldığın yerden devam et`, resume from the current working tree plus `docs/v1-progress.md`; do not reconstruct or redesign the whole project from chat history.
- Read only the code and documentation needed for the current V1 slice. Avoid broad repeated repository audits, repeated external research, and repeated architecture analysis unless new evidence makes them necessary.
- **Bound each Codex turn:** select the next coherent, verifiable V1 implementation slice from the checkpoint; implement and test that slice; create a safe commit/PR as appropriate; update `docs/v1-progress.md` with evidence and the exact next action; then STOP the turn and report. Do not autonomously chain all remaining V1 requirements into one unbounded turn, even when the user's overall goal is to finish V1. A bounded turn is an execution boundary, NOT a scope reduction or a declaration that V1 is done.
- If the slice is unexpectedly large, preserve a safe intermediate checkpoint and stop rather than indefinitely expanding the tool loop. Never claim to know remaining Codex quota unless a tool actually reports it. If the tool cannot see quota, acknowledge that limitation; a prompt cannot guarantee a token budget.
- Use targeted tests while editing. Run the full quality gate once a coherent slice is ready for checkpoint/merge/release instead of repeatedly after every tiny change.
- Create safe coherent commits during long work. Before ending a turn or when usage is constrained, leave a clean checkpoint and update `docs/v1-progress.md` with evidence and the exact next action. Protect any pre-existing uncommitted work before syncing or switching branches; do not discard it.
- On the next separately authorized turn, resume from that checkpoint and select the next `OPEN`/`PARTIAL` acceptance row. Continue the *overall project* across bounded turns until all required rows are `DONE`; never reduce the owner's V1 scope to make a turn appear successful.
- Never declare owner-accepted V1 complete until the acceptance document is fully satisfied and the owner explicitly accepts the release.

## Product boundary

- This is a medication organization and adherence product, not a diagnostic or prescribing system.
- Never implement automatic dose recommendations or medical conclusions.
- Use synthetic data in source control, tests, screenshots, and demos. Never commit real health data.
- Preserve an audit trail for treatment, administration, inventory, and permissions changes.

## Architecture rules

- Keep the server as a modular monolith until measured needs justify separation.
- Mobile is offline-first. User actions write locally first and sync later.
- Inventory is ledger-based. Never silently overwrite stock history.
- Inventory counts create count sessions and reconciliation entries. Corrections create a new revision; they do not rewrite an accepted historical event.
- Treatment schedules are effective-dated versions. Editing a schedule must not alter its historical period.
- Store quantities exactly. Do not use binary floating-point for medication amounts.
- Model household membership and authorization from the beginning, even while the initial UI defaults to one household.
- User identity, household membership, and future paid subscription/entitlement are separate concepts.
- All user-facing text must use translation keys. Turkish and English are the initial locales.

## Quality gates

Run the relevant checks before proposing a commit:

```text
dotnet test MedicationTracker.slnx
pnpm lint
pnpm test:web
pnpm typecheck:mobile
pnpm build:web
```

Add tests for dose generation, fractional quantities, inventory conservation, count reconciliation, sync idempotency, authorization, time zones, daylight-saving transitions, and reminder rescheduling.

## Generated framework guidance

- Follow more specific `AGENTS.md` files under an app directory.
- For Next.js, read the installed version's guidance under `apps/web/node_modules/next/dist/docs/` before changing web code.
- For Expo, consult the exact installed SDK documentation before changing native configuration.

## Git and documentation

- Use small, coherent commits with imperative messages.
- Do not commit secrets, local databases, build artifacts, certificates, keystores, or real medical documents.
- Update `PROJECT.md`, ADRs, and the relevant Notion task when scope or architecture changes materially.

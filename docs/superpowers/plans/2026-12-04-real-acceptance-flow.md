# Full Product Acceptance Runner Implementation Plan

> **For agentic workers:** Follow this plan task-by-task with TDD. Implement only on branch `feat/verify-acceptance` in `.worktrees/acceptance-automation`; do not merge into `main`.

**Goal:** Replace the placeholder `npm run verify:acceptance` with an isolated, reproducible PostgreSQL-backed run of the public evaluator's product flow using the default gateway and real application routes.

**Architecture:** Extend the existing Compose-backed test harness with a dedicated `acceptance` suite root and add one serial end-to-end acceptance test. The test starts the production Express app and the real payment worker against the harness's isolated PostgreSQL database, drives organizer/participant/API flows through production HTTP routes, asserts database state and rendered/API responses, and always cleans up fixtures, worker, server and pool. Existing gates and the product Compose lifecycle remain separate commands.

**Tech Stack:** Node.js 22, TypeScript, Express, PostgreSQL 17, Vitest, Supertest, Docker Compose.

---

### Task 1: Register an isolated acceptance suite

**Files:**
- Modify `package.json` to replace the `verify:acceptance` exit-2 stub with `node scripts/test-suite.mjs acceptance`.
- Modify `scripts/test-suite.mjs` to map `acceptance` to `tests/acceptance` and run that suite with `--no-file-parallelism`.
- Test: `tests/acceptance/full-flow.test.ts`.

- [ ] Write the smallest acceptance smoke test that confirms the harness can migrate/seed a real PostgreSQL database, create the application, and get `/health`.
- [ ] Run `npm run verify:acceptance`; confirm it reaches the new suite and fails for the intentionally missing smoke-flow test/module rather than the old “pending F02-F06” message.
- [ ] Add the suite mapping and script entry with the existing isolated Compose project naming and cleanup behavior unchanged.
- [ ] Run `npm run verify:acceptance`; require smoke test pass and verify its Compose project and test image are cleaned up on both success and failure.
- [ ] Commit this independently testable harness change.

### Task 2: Exercise the evaluator flow through real routes

**Files:**
- Modify `tests/acceptance/full-flow.test.ts`.
- Read `DESAFIO.md` steps 1–17, `docs/features/F04-storefront/contract.md`, `docs/features/F05-partner-api/contract.md`, and `docs/features/F06-organizer-operations/contract.md` before implementing assertions.

- [ ] Add helpers for CSRF extraction, organizer sign-in, event creation/edit/publication, partner API requests, polling persisted ticket states, and database fixture cleanup. Do not call domain services to perform evaluator actions; use the actual HTTP routes and persistent sessions.
- [ ] Start `createApp()` on an ephemeral localhost port, run migrations/seed, and start a real `PaymentWorker` with default schedule/timing. Do not replace payment timing with accelerated values.
- [ ] Exercise event privacy, past-date rejection, publication/listing, new participant registration/login, storefront purchase with `0001`, pending-to-confirmed within five seconds, partner `0004` pending reservation, capacity denial from both storefront and API before settlement, real slow decline, capacity release, and subsequent `0001` partner confirmation.
- [ ] Exercise rejected capacity reduction, accepted price/capacity edit, purchase at the new frozen price, exact dashboard totals, successful/repeated/pending/invalid-code check-in outcomes, and organizer A/B, participant and visitor data isolation.
- [ ] Exercise E2 owner-B purchase/check-in code isolation; E3 `0003` slow pending and `0001` confirmed purchases, event cancellation, API/storefront hiding/refusal, pending cancellation, confirmed refund, late-worker no-op, and cancelled dashboard values.
- [ ] Exercise E4 and E5 as separate fresh capacity-5 events with 30 concurrent real partner HTTP requests each; assert exactly five `202`, 25 `409`, no `5xx`, and dashboard occupancy five.
- [ ] Exercise all three partner routes with absent/invalid API keys, invalid card `422`, nonexistent ticket `404`; verify no submitted card digits leak into captured output/logs.
- [ ] Use cleanup in `afterAll` with `try/finally`-safe server/worker/pool shutdown and delete only IDs created by this test. Never delete or reset demo seed accounts.
- [ ] Run the focused acceptance suite; assert it is deterministic, uses default 2.5/35-second schedule, and completes within a documented bounded timeout. Fix the test or production defect at its source; never weaken challenge assertions.
- [ ] Commit the full evaluator-flow test separately.

### Task 3: Verify the shipped command and regression gates

**Files:**
- No production files beyond the harness changes in Task 1.
- Test: `tests/acceptance/full-flow.test.ts` and all existing suites.

- [ ] Run `npm run verify:acceptance` from a clean clone and capture exit code, step-level assertions and runtime; it must no longer print the pending stub message.
- [ ] Run `npm run gates` from the same clean clone after the acceptance run; require lint, typecheck, build and all tests to pass.
- [ ] Separately verify the README `up` → repeated `seed` → `down` → `up` → `down` lifecycle on a non-default host port; after each `down`, confirm the port is closed and the exact Compose project has no running containers. Do not fold destructive cleanup into acceptance test code.
- [ ] Run `git diff --check`, inspect all changed paths, verify root user files are untouched, and commit only the plan and acceptance-runner/test files.

### Boundaries and acceptance notes

- This command proves the product behaviors exercised by steps 2–16; repository/document/PR-history audit in step 18 remains a distinct finalization requirement and must not be falsely marked complete by the test.
- Do not mark feature statuses `completed`, fabricate independent evaluation reports, or claim the global challenge complete from a passing product-flow test alone.
- Preserve the default payment gateway schedule, shared `purchaseTicket()` invariants, PostgreSQL lock protocol, auth-before-body ordering, and existing concurrency gates.

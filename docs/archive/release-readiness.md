# December 1 release-readiness tasks

Created November 20, 2026, at the owner's request. These are tracked work items, not a claim that a background worker has started. No worker is assigned yet. The release date is a target, not permission to waive a gate. Whether the release is general availability or a public beta remains the owner's decision.

## Task board

| task | priority | status | depends on |
|---|---|---|---|
| [REL-001 — Rehearse Spaces beta migration](#rel-001--rehearse-spaces-beta-migration) | P0 | Ready for investigation; upstream answers needed | beta/candidate availability |
| [REL-002 — Complete security sign-off](#rel-002--complete-security-sign-off) | P0 | Ready for investigation | none |
| [REL-003 — Prove failure recovery](#rel-003--prove-failure-recovery) | P0 | Ready for investigation | none |
| [REL-004 — Validate fresh-user installation](#rel-004--validate-fresh-user-installation) | P0 for advertised platforms | Ready for investigation | release candidate |
| [REL-005 — Validate paid-service behavior](#rel-005--validate-paid-service-behavior) | P0 if accepting payments | Ready for investigation | test-mode billing environment |
| [REL-006 — Establish operations and make the launch decision](#rel-006--establish-operations-and-make-the-launch-decision) | P0 | Ready for investigation | all applicable gates |

Every completed task needs an evidence entry: tested commit/image, environment, steps, expected and actual result, artifact location, remaining limitations, and reviewer. Redact secrets and private content. Existing code or a checked box in the older roadmap is not sufficient evidence. Work in isolated worktrees; follow AGENTS.md for pushes and deployments.

## REL-001 — Rehearse Spaces beta migration

**Outcome:** a supported, rehearsed path off the alpha PDS, without losing identities or agent state.

- [ ] Confirm the supported alpha-to-beta path with Bluesky; distinguish confirmed guidance from our November 14 proposal in [decisions.md](../decisions.md).
- [ ] Resolve account/DID, `kem` key, space-reference, OAuth-scope and external-PDS compatibility questions.
- [ ] Inventory accounts, public repos, spaces, records, blobs and memberships, including invited owners who must participate.
- [ ] Rehearse against a copied dataset on a separate beta/candidate stack; verify counts, values, blob integrity, links and membership. Where representation changes intentionally, document the transformation instead of claiming byte equality.
- [ ] Demonstrate backup restoration; time the migration and prepare a cutover checklist, rollback boundaries and abort conditions. Document writes that could not be preserved by a rollback.
- [ ] Exercise sign-in, agent creation, a conversation, memory, a tool approval and a runner with an owner on another compatible PDS.
- [ ] Obtain owner approval for the production cutover plan. If a candidate is unavailable before launch, record that as an unresolved blocker rather than a successful rehearsal.

**Approval gate:** no production account moves, PLC operations, DNS changes, production restores or cutover under this task without explicit approval. Human outreach is coordinated with the owner.

**Evidence/status:** not assessed. Starting points: [decisions.md](../decisions.md), [hosting.md](../hosting.md), `src/migrate.ts`.

## REL-002 — Complete security sign-off

**Outcome:** no unresolved critical/high release findings, with deployed fixes and regression evidence.

- [ ] Reconcile the audit with current code and the actual deployed image; classify each finding as confirmed, fixed, not reproducible, or explicitly accepted by the owner. Old investigation notes are not current deployment evidence.
- [ ] Verify tenant isolation for accounts, agents, records, private images, model credentials, computers and runs.
- [ ] Exercise cross-owner approval attempts, forged/stale/replayed approval identifiers, revoked runner tokens and invite abuse.
- [ ] Check URL/network boundaries, malformed HTTP requests, upload/body limits, stored HTML and secret redaction.
- [ ] Give every confirmed vulnerability a reproducer and regression test; verify fixes at the release candidate.
- [ ] Record the review and any remaining risk decisions. Keep exploit details, credentials and user content out of public documentation.

**Approval gate:** no attacks against other users, destructive production probing, credential rotation or security-sensitive deployment without approval. Use fixtures and owned test accounts by default.

**Evidence/status:** not assessed. Do not infer that all findings remain open or that all are closed from prior commits alone.

## REL-003 — Prove failure recovery

**Outcome:** interruptions recover predictably without repeating destructive work or double-counting charges.

- [ ] Build a fault-injection matrix for service restart, runner disconnect/crash, lost responses, duplicate requests and provider failures.
- [ ] Exercise interruptions before dispatch, during tool execution, after side effects but before result acknowledgement, and while an approval waits.
- [ ] Verify persisted conversations, queued messages, jobs, approvals and helper results recover or expose an actionable interrupted state.
- [ ] Demonstrate at-most-once behavior for non-replay-safe tools; distinguish deliberately retryable operations and verify idempotency keys.
- [ ] Verify charging and usage records for partial/failed/retried requests. Reconcile with REL-005.
- [ ] Run concurrent-owner/thread scenarios and document any unsupported recovery cases and safe operator actions.

**Approval gate:** use a disposable stack and fake side effects. Do not crash production, kill real user jobs or replay real commands without approval.

**Evidence/status:** not assessed. Existing persistence/recovery features must be exercised, not rebuilt merely because ROADMAP.md is stale.

## REL-004 — Validate fresh-user installation

**Outcome:** a person unfamiliar with Languid completes the advertised flow on each supported platform.

- [ ] Define the supported OS/browser/Node matrix and explain prerequisites before installation.
- [ ] Have a fresh user install, sign in, create an agent, connect a computer, grant/deny an approval, receive a result and return to the same conversation.
- [ ] Test the same flow in browser chat and the CLI/Pi client, including expired sessions, denied permissions and an offline computer.
- [ ] Validate versioned install, legacy-install adoption, update check, explicit update, failure rollback and restart guidance without changing developer checkouts.
- [ ] Run the updater on an actual Windows host; structural PowerShell tests are not runtime validation.
- [ ] Decide and validate the Mac signing/notarization/distribution policy; document what changes require rebuilding the native wrapper or renewing permissions.
- [ ] Fix blocking onboarding failures and retest with someone other than the implementer.

**Approval gate:** use test accounts and separate install directories. Do not replace a user's existing installation, grants or running clients without consent.

**Evidence/status:** partial foundation only. Client 1.1.0 discovery/installers are deployed; an isolated real Unix install and fixture update/rollback passed. Actual Windows runtime and independent novice onboarding remain to be assessed. See [development.md](../development.md#client-releases-and-updates).

## REL-005 — Validate paid-service behavior

**Outcome:** credit purchases, spending and reversals reconcile, with effective spending controls.

- [ ] Exercise test-mode checkout, successful/failed/pending payment, cancellation and repeated callbacks; credit must come from verified webhooks, not browser success redirects.
- [ ] Test duplicate, invalid-signature, out-of-order and delayed webhooks, including service restarts around ledger writes.
- [ ] Reconcile purchases, provider usage, markups, budget exhaustion, refunds, disputes and sandbox subscriptions where advertised.
- [ ] Demonstrate per-owner/global limits and the operator's emergency spending shutoff. Distinguish inferred cost estimates from provider-confirmed charges.
- [ ] Document failed-payment/refund/support handling and confirm prices and cancellation behavior match the product pages.
- [ ] With explicit approval, perform a minimal real-payment smoke test and reconcile it, or record why live billing is not yet enabled.

**Approval gate:** no real charges, refunds, disputes, subscription changes or financial-account configuration changes without approval. Start with fixtures and Stripe test mode.

**Evidence/status:** not assessed. Billing already exists; this task validates it rather than assuming it must be implemented.

## REL-006 — Establish operations and make the launch decision

**Outcome:** an operated, supportable release with a written go/no-go decision.

- [ ] Refresh the roadmap against current code and turn release blockers into this board; keep feature requests separate.
- [ ] Define an owner-approved feature freeze and release candidate; run the full configured suite and record failures, skips, flaky tests and baseline failures honestly. Verify CI gates and deployed artifact contents, not just local source tests.
- [ ] Run a multi-day soak and the concurrency/recovery drills from REL-003; watch capacity, provider errors, queue latency, cost and storage growth.
- [ ] Verify backup scheduling, failure alerts, restore procedures, status/incident communication and a named support contact.
- [ ] Document retention, account deletion, export/portability expectations, privacy and terms; get the appropriate human/legal review rather than treating generated prose as approval.
- [ ] Prepare launch-day monitoring, escalation, rollback and spending-limit runbooks; assign a human decision-maker.
- [ ] Review evidence for REL-001 through REL-005. Record the owner's decision: GA, limited public beta, or postponement, with supported platforms, limits and unresolved dependencies stated publicly where appropriate.

**Approval gate:** no public release announcement, removal of invite/access controls, production load test or legal-policy publication without approval. A date does not override an unproven platform migration.

**Evidence/status:** not assessed. Suggested order: investigate upstream migration and security first; parallelize recovery/onboarding/billing; freeze and soak after blockers have fixes. This is a proposed sequence, not an agreed calendar.

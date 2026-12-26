# Historical documents

These execution records are retained for provenance and review context. They are not current requirements. For current status, use the [documentation map](../README.md) and [implementation status](../implementation-plan.md).

The [original test inventory](pr-test-inventory.md) records the platform-routing baseline.

| File                                                                           | Former root-level name                   | Purpose                                                      | Delivery evidence                                             |
| ------------------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| [dependency-migration-plan-20260916.md](dependency-migration-plan-20260916.md) | `Dependency-Migration-Plan.md`           | Dependency migration sequence and release evidence.          | PRs #59–#66 and the 0.2.7 nightly are recorded in the file.   |
| [nightly-ui-merge-plan-20260909.md](nightly-ui-merge-plan-20260909.md)         | `Nightly-UI-Merge-Plan.md`               | UI feedback integration and nightly preparation record.      | PRs #44–#51 and final-gate evidence are recorded in the file. |
| [ui-improvements-20260909.md](ui-improvements-20260909.md)                     | `UI-Improvemnts.md`                      | UI feedback brief, implementation notes and visual evidence. | PRs #44–#51 are mapped to the eight feedback areas.           |
| [ui-overhaul-plan-20260908.md](ui-overhaul-plan-20260908.md)                   | `appUIoverhaul.md`                       | Earlier desktop and hosted-service design brief.             | PR #32 and integration commit `00827cd` are recorded.         |
| [collection-16-plan.md](collection-16-plan.md)                                 | `docs/collection-16-plan.md`             | Collection 16 feedback implementation plan.                  | See the file.                                                 |
| [engineering-audit.md](engineering-audit.md)                                   | `docs/engineering-audit.md`              | Earlier engineering audit.                                   | See the file.                                                 |
| [engineering-follow-up-20260918.md](engineering-follow-up-20260918.md)         | `docs/engineering-follow-up-20260918.md` | September 18 engineering follow-up proposal.                 | See the file.                                                 |
| [feedback-implementation-plan.md](feedback-implementation-plan.md)             | `docs/feedback-implementation-plan.md`   | Earlier feedback implementation plan.                        | See the file.                                                 |
| [feedback-plan-20260918.md](feedback-plan-20260918.md)                         | `docs/feedback-plan-20260918.md`         | September 18 feedback observations.                          | See the file.                                                 |
| [feedback-record-2026-09-21.md](feedback-record-2026-09-21.md)                 | `docs/feedback-record-2026-09-21.md`     | September 21 feedback record.                                | See the file.                                                 |
| [follow-up-plan-20260918.md](follow-up-plan-20260918.md)                       | `docs/follow-up-plan-20260918.md`        | September 18 capture, shortcut and changelog follow-ups.     | See the file.                                                 |
| [imnota-collection-04-review.md](imnota-collection-04-review.md)               | `docs/imnota-collection-04-review.md`    | Collection 4 review notes.                                   | See the file.                                                 |
| [implementation-verification.md](implementation-verification.md)               | `docs/implementation-verification.md`    | Schema-3 benchmark and its limits.                           | See the file.                                                 |
| [pr-review-2026-09-05.md](pr-review-2026-09-05.md)                             | `docs/pr-review-2026-09-05.md`           | September 5 PR review record.                                | See the file.                                                 |
| [repository-review-2026-09-08.md](repository-review-2026-09-08.md)             | `docs/repository-review-2026-09-08.md`   | September 8 disposition of older plans and dependency work.  | See the file.                                                 |
| [stable-nightly-release-plan.md](stable-nightly-release-plan.md)               | `docs/stable-nightly-release-plan.md`    | Stable/nightly channel design record.                        | See the file.                                                 |

The living implementation document was deliberately moved to [`docs/implementation-plan.md`](../implementation-plan.md), not this folder, because it contains current release facts and open acceptance work.

Additional archived records:

- [October 31 VM reproducer](nightly-vm-reproducer-20261031.md): pinned historical installer verification, its partial Node 22 result, and where to find the removed reproducer in Git history.
- [Feature verification](next-features-verification.md): September feature integration and 0.2.7 checks; its capture defaults and feature limits are historical.
- [UI overhaul implementation](ui-overhaul/implementation.md) and its concept images: September desktop and hosted-service design delivery record, moved from `docs/ui-overhaul/`.
- [UI feedback screenshots](ui-feedback/): visual evidence referenced by the September UI improvement record, moved from `docs/ui-feedback/`.
- [Collections and simple screenshot context](subfolders-simple-context.md): earlier summary of the collection workflow; the [user guide](../user-guide.md) is current.
- [Electron cache experiment](build-cache-experiment.md): completed PR #42 measurements and the decision to remove the experimental caches.
- [Recovery unification plan](recovery-unification-plan.md): early proposal superseded by the [September 26 design](../recovery-unification-design.md); saves already share a journal, while delete/Undo consolidation remains a proposal.

# Architecture Decision Records

An ADR records **one architecturally significant decision**: the forces that made it necessary,
the option taken, the options rejected and why, and the consequences the team accepts as a result.
It is a historical record, not documentation of the current system — read the code for that.

## Filename convention

    ADR-NNNN-kebab-case-title.md

Numbers are a flat, monotonically increasing sequence starting at `0001`, allocated in order of
acceptance. They are **not** phase, milestone, or PR numbers. `ADR-0001` established this directory.

## Status vocabulary

| Status | Meaning |
|---|---|
| `Proposed` | Under discussion; not yet binding. |
| `Accepted` | Binding. The codebase is expected to reflect it. |
| `Superseded by ADR-NNNN` | Replaced. The record stays; the decision no longer holds. |

## Sections

Every ADR has these five, in this order:

- **Status** — one of the above, plus date and any decision/milestone references.
- **Context** — the forces at play, stated as facts. What was true that made a decision necessary.
- **Decision** — what was decided, in the active voice ("we do X"), not hedged.
- **Alternatives considered** — each real option, each with the reason it was rejected.
- **Consequences** — what follows: the positives, the accepted costs, and what explicitly does *not*
  change.

## Immutability

**An Accepted ADR is never edited to change its decision.** Reversing or amending a decision means
writing a NEW ADR that supersedes the old one, and marking the old one `Superseded by ADR-NNNN`.
Typo and link fixes are fine. The value of the record is that it says what we believed *then*.

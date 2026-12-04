---
name: spec
description: Write a sprint spec .md — the planning contract for one Linear issue. Use during Phase 1 · Design after the grill session, before creating the Linear issue. The spec is a working file that is never committed: once the code ships, the code and its tests are the truth.
---

# /spec — Draft and Ratify a Sprint Spec

**What:** Draft a sprint spec at `specs/<project>/<milestone>/<layer>/<KEY-N-[linear-issue-title-slug]>/spec.md` — the planning contract that gates Phase 2 implementation. The folder slug is the Linear issue title, lowercased and hyphenated (e.g. "Set Up Local PostgreSQL" → `PROD-5-set-up-local-postgresql/spec.md`). For cross-layer integration work (see exception below), the `<layer>` segment is omitted: `specs/<project>/<milestone>/<KEY-N-[slug]>/spec.md`.

The `<layer>` must be exactly one of the seven implementation layers. Each spec lives in exactly one layer — the layer that owns the primary deliverable.

| Layer | Folder | What belongs here |
|---|---|---|
| Domain libs | `01-domain-libs` | Domain entities, services, repositories, business rules |
| Integration libs | `02-integration-libs` | Third-party clients, providers, external API wrappers |
| BFF | `03-bff` | API controllers, guards, modules, BFF logic |
| Webhook processors | `04-webhook-processors` | Inbound webhook handlers and event routing |
| Temporal | `05-temporal` | Workflows, activities, workers, schedules |
| FE UI | `06-fe-ui` | FE components, routes, state, client-side logic |
| E2E | `07-e2e` | Full system end-to-end test suites, global-setup, test infrastructure |

A spec that touches multiple layers belongs in the layer of its **primary deliverable** — the artifact that makes everything else verifiable. If the spec cannot be assigned to one layer without omitting a substantial independent deliverable, split it into separate specs before drafting.

**Exception — cross-layer integration and correctness work:** Some specs exist to wire together, correct, or extend a feature that already spans multiple layers — not to introduce a new capability confined to one layer. When none of the layers involved is independently valuable on its own (e.g., a corrected status write has no observable effect without the read side that exposes it, and that read side is meaningless without the write side being correct), do not force a single-layer assignment and do not split. Write one spec covering every layer it touches, and place it directly under the milestone folder with no layer subfolder — this matches how issues that wire an already-existing feature end-to-end are organized once a milestone has moved past building new per-layer capability into integrating and correcting what already exists.

**Why:** Unstructured design produces Zone 2 specs (cheap to generate, hard to verify); mandatory Core Logic + Action Items with deterministic verify clauses bounds verification to a binary pass/fail check per item.

**How:** After the grill session, draft the spec using the template below. Present the draft to the user. Iterate on flagged sections until the user explicitly approves all three: Zone 1 check, Core Logic diagram, and every Action Item. The spec is a working file, not a record: `specs/` is gitignored, the spec lives only in the worktree, and it is discarded with the worktree after merge — the shipped code and its tests are the truth.


## SOP

```mermaid
flowchart TD
    START(["/spec invoked"])
    START --> DRAFT

    DRAFT["Draft spec from template"]
    MERMAID["Run /mermaid-concise-logic on Core Logic diagram"]
    PRESENT["🛑 Present draft · wait for approval"]
    DRAFT --> MERMAID --> PRESENT

    APPROVED{"Human approves?"}
    PRESENT --> APPROVED

    APPROVED -- "yes" --> DONE(["Spec file saved"])
    APPROVED -- "no" --> ITERATE["Revise flagged sections"]
    ITERATE --> MERMAID
```

## Structured Output: Spec Builder Status

Print at the top of every response without exception.

**Format:**
```
▶ /spec · [drafting | reviewing | done]
  📄 File:    [path or "not yet named"]
  🔄 Status:  [drafting | awaiting approval | approved]
```

**Example:**
```
▶ /spec · reviewing
  📄 File:    specs/mvp-production-rewrite/m1-foundation/01-monorepo-tooling/PROD-2-initialize-monorepo/spec.md
  🔄 Status:  awaiting approval
```

## Hard Rules

**Zone 1 Check Names a Specific Stage**
- **What:** The Zone 1 check must identify which capital-cycle or execution stage this advances (Sourcing / Underwriting / Deployment / Recovery / Design / Test derivation / Implementation / Code review) and explain why it moves that stage toward Zone 1.
- **Why:** A vague claim ("this is Zone 1") cannot be verified — without a named stage and a reason, the check is unfalsifiable and provides no planning signal.
- **How:** Reject any Zone 1 check that doesn't name a stage. If the user can't articulate which stage, continue grilling before drafting.

**Core Logic Diagram Is Specific and Non-Placeholder**
- **What:** Every node is a noun or verb specific to this issue; edges are directional; forbidden paths are explicit via a `Never:` constraint or marked edge. Group related nodes into labeled `subgraph` blocks to expose the distinct layers of logic (e.g., validation, business rules, persistence, external calls) — each layer should be scannable independently before the reader traces the full flow. After drawing the diagram, invoke `/mermaid-concise-logic` (via the Skill tool) to ensure all node labels are concise and specific — not raw code syntax, and not vague paraphrases — before presenting the draft.
- **Why:** Generic labels ("process", "handle", "manage") produce a diagram that could describe any system — it conveys no intent and cannot be verified against the implementation. A flat list of nodes with no grouping buries the structure: the reader cannot tell which steps belong to the same concern or which layer owns a decision. Subgraphs surface that hierarchy without adding new nodes or changing the flow.
- **How:** Before drawing nodes, identify the distinct logical layers this issue spans. Each layer becomes one subgraph. Nodes that cross layers (e.g., an orchestrator that calls both validation and persistence) live outside all subgraphs and connect into them. If the diagram cannot be drawn with specific nodes and at least one subgraph boundary, the design is not ready. Block approval until it can. Never skip the `/mermaid-concise-logic` pass — even when labels already look readable.

**Every Verify Clause Is a Runnable Command**
- **What:** Each Action Item's Verify line is a pasteable shell command with a deterministic expected output — binary pass/fail, no "should" or "approximately".
- **Why:** A non-runnable verify clause cannot gate Phase 2 build — the test derivation step requires a verifiable acceptance criterion per item.
- **How:** If an item cannot be verified with one command, split it into smaller items until each one can.

**Action Items Describe What, Never How**
- **What:** Each `Implement:` line names the artifact to create or modify and its purpose in one sentence. It never lists imports, function signatures, variable names, parameter lists, or line-by-line instructions.
- **Why:** Listing every import and every line turns the spec into pseudocode — the implementer is no longer making decisions, they are transcribing. That is Zone 2: the spec is cheap to write but verification requires reading the whole implementation to check whether the pseudocode was followed correctly. The Core Logic section and diagram already capture design intent; the Action Item just names the file and what it contributes.
- **How:** If an `Implement:` line contains a code snippet, a function signature, an import path beyond the file being created, or more than two sub-bullets, strip it back to: file path + one-sentence purpose. Move any structural detail that is genuinely load-bearing into the Core Logic section instead.

**Overview Stays at Business Reasoning Level**
- **What:** The Overview's What/Why/How fields must describe the business outcome, the business need, and the strategic approach — not implementation details. No framework names, file paths, config patterns, package names, or schema shapes belong in the Overview.
- **Why:** Technical detail in the Overview conflates intent with implementation. Reviewers can no longer tell whether the right problem is being solved — they can only tell whether the chosen tools are being used correctly. That is Zone 2 verification.
- **How:** If a sentence in the Overview names a library, a file, a table, a config key, or a code pattern, move it to Core Logic or an Action Item. The Overview should be fully understandable by a non-engineer who knows the business.

**Write file first, print path only — never print contents in the terminal**
- **What:** Write the spec file to disk, then print one line: `Review: <absolute path>`. Never print spec content in the terminal.
- **Why:** The human reviews in VS Code, not the terminal. Printing content forces them to read in the wrong place and re-read when they open the file.
- **How:** Write file → print `Review: <absolute path>` → wait for approval or change requests. If changes are requested, edit the file and print the path again.

**File Tree Is a Real Nested Tree**
- **What:** The File Tree section is drawn as an actual directory tree — `├──`, `└──`, and `│` branches — with files grouped under their shared parent directories. It is never a flat list of full repeated paths, one per line.
- **Why:** A flat list repeats the same parent directory on every line, so the reader has to re-parse each path character by character to see which files actually share a folder. A real tree shows that structure at a glance — grouping is exactly what makes a file tree faster to scan than the list it replaces.
- **How:** Group every file by its parent directory before drawing the tree. A directory that contains more than one touched file gets one tree branch listing both underneath it, not two separate full-path lines. Keep the trailing `# comment` on each leaf explaining its role, same as before — only the path formatting changes.

## Template

Draft the spec in plain English using this structure:

````markdown
# [Title]

## Overview

**What:**
[the business capability this delivers — what the business can do after this that it could not do before. No framework names, file paths, or technical terms.]

**Why:**
[the business problem or gap this closes — why the business is blocked or at risk without it. No implementation rationale.]

**How:**
[the strategic approach in one or two sentences — what the system will do at a business level, not which tools or patterns will be used to build it.]

**Zone 1 check:**
[which Zone 1 table this advances — capital-cycle (Sourcing / Underwriting / Deployment / Recovery) or execution (Design / Test derivation / Implementation / Code review) — and why it moves that stage toward Zone 1]

---

## Core Logic

```mermaid
[flowchart — group related nodes into labeled subgraph blocks by logical layer (e.g., validation, business rules, persistence, external calls); each layer scannable on its own before the reader traces the full flow; graspable in 30 seconds by someone who hasn't read the text]
```

- Always: [invariant that holds at every node in the diagram]
- Never:  [condition whose presence means the system is in an error state]

---

## File Tree

```
[a real nested directory tree, using ├── / └── / │ branches, of every file created or modified by this spec — files sharing a parent directory grouped under one branch, never a flat list of repeated full paths — one trailing comment per leaf explaining its role]
```

---

## Action Items

**[ ] [title — one-line summary]**

Implement: [one sentence — file path + what it contributes. No imports, no function signatures, no parameter lists, no sub-bullets. e.g. "Create `apps/fintech/temporal/worker/src/workflows/invoice-factoring/invoice-factoring-recourse.workflow.ts` implementing `invoiceFactoringRecourseWorkflow` per the Core Logic diagram, and exporting the `submitRecourseOutcome` update definition."]

Verify:
```
[exact command to run]    ← pasteable as-is; e.g. `pnpm nx show projects`
```
→ [exact expected output] ← binary pass/fail; e.g. `exits 0, lists all declared projects`
````

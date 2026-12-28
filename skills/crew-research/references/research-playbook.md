# Research playbook

Techniques for answering a codebase question with evidence efficiently and
without editing anything. Use with `crew-research` SKILL.md.

## 1. Turn the request into answerable questions

Before searching, write the question in one line and split it into 2–4
sub-questions. Example:

> Request: "Should we add a migration for the new field?"
> Sub-questions: Where is the persisted schema defined and versioned? What
> happens when the stored version differs? Which tests cover old records? Is
> there any existing migration path?

If a sub-question cannot be answered from the repo (product decision, external
data), mark it as out of scope or an open question instead of guessing.

## 2. Search strategy

1. **Start broad with names, then narrow.** Search for distinctive symbols,
   error messages, config keys, route strings and file names:
   `grep -n "SCHEMA_VERSION|schemaVersion"`, `glob "**/*retry*"`.
2. **Read the definition and its neighbours.** Open the whole function/module
   around a hit; look at exports, types and comments.
3. **Follow edges:** callers (grep the symbol), imports (who imports this
   module), registrations (where a handler/tool/command is wired), config
   (where a flag is read), tests (what is pinned), docs (what is claimed).
4. **Look for the negative space:** is there a path that should handle X but
   doesn't? Are there TODO/FIXME/disabled branches? Are there two
   implementations (legacy and new)?
5. **Stop when additional searches repeat the same files.** Summarise and note
   what you did not inspect.

Search-tool tips:

- Use regex alternation for synonyms (`retry|backoff|attempt`) and literal
  punctuation carefully.
- Case sensitivity matters for identifiers vs prose.
- In monorepos, search from the narrowest plausible package first, then widen.
- When a search returns many hits, list the unique files and read the most
  central ones fully rather than skimming twenty snippets.

## 3. Reference following checklist

For each key symbol or module:

- [ ] Definition (type/signature/implementation) read.
- [ ] All callers found and their expectations noted.
- [ ] Registration/wiring found (plugin setup, route table, DI, event bus).
- [ ] Config/env inputs identified (defaults, validation, docs).
- [ ] Tests read (what's covered, what's missing, fixtures used).
- [ ] Related docs/comments checked against code.
- [ ] Persistence/serialization/back-compat implications checked.

## 4. Git archaeology

When allowed (read-only git commands), history answers "why is this like
this?" and "when did it change?":

```sh
git log --oneline -20 -- path/to/file.ts        # recent changes to a file
git log -S 'symbolName' --oneline -- src/       # commits adding/removing a string
git log -G 'regex' --oneline                    # commits whose diff matches
git blame -L 80,110 path/to/file.ts             # who last changed these lines and when
git show <sha> --stat                           # what a commit touched
git show <sha> -- path/to/file.ts               # the actual diff
git log --oneline --grep='keyword'              # commit messages
git merge-base --is-ancestor <a> <b> && echo yes
```

Use history to distinguish deliberate behavior (commit message, PR context)
from accidents. Do not attribute intent without evidence; quote the commit
subject/sha when it matters.

## 5. Docs, web and libraries

- Read the repo's docs and comments, but verify current behavior in code.
- For library/API questions, use official docs or Context7 when available; do
  not state version-specific facts from memory. Cite the URL/title.
- If a web fetch/search is denied or unavailable, say so and answer from the
  repo only.

## 6. Read-only discipline

You may run read-only commands (git log/show/blame/diff/status, `rg`, `ls`,
`cat`, `node -e` that does not write, test commands only if the coordinator
explicitly allowed them and they leave no repo changes). You must not:

- edit/create/delete files, run formatters or generators in write mode,
  `git add/commit/checkout/switch/reset`, `npm install`, database mutations,
  or anything that changes remote state;
- run the application in a way that writes persistent files to the repo
  (a dev server should be left to QA/workers unless the brief asks and allows).

If a command changes state or is denied, stop and note it.

## 7. Evidence, confidence and uncertainty

- Every factual claim gets `path:line` or `path:a-b`.
- **High**: directly read in code and pinned/confirmed by tests or an executed
  read-only check. **Medium**: clear in code but tests missing, or one call
  path partially traced. **Low**: inferred from naming/docs or partial reading
  — label as such.
- State assumptions explicitly: "Assumes production uses the default config;
  not verified."
- If sources conflict, show both and say which you trust and why.
- If the answer is "not found", list the searches/paths you checked; that is
  useful evidence for the coordinator.

## 8. Worked example

**Question:** "Where is the Crew root state persisted and what happens on a
schema version mismatch?"

**Illustrative findings shape:**

```text
Answer: The root record is stored under `crew/root/<rootID>` via the storage
adapter in src/crew/deps.ts, with `schemaVersion: 1`; any other version is
ignored with a warning and the root starts empty (no migration path).

Findings
- STORAGE_PREFIX = "crew/root/" and SCHEMA_VERSION = 1 — src/crew/roots.ts:11-12
- Persist writes schemaVersion + snapshot of tasks/modelOverrides — src/crew/roots.ts:190-205
- Hydrate reads via deps.storage.get and rejects mismatched versions — src/crew/roots.ts:242-252
- Storage adapter passes through to host storage — src/crew/deps.ts:615-622
- Tests pin version 1 and assert version 99 is ignored — test/crew/runtime.test.ts:73-80,170-177

Confidence: high (code and tests agree)

Risks / implications
- Changing SCHEMA_VERSION without a migration discards existing stored roots.

Open questions
- Is persisted root state considered disposable across upgrades? (product decision, not in repo)
```

## 9. Delivery checklist

- [ ] Direct answer in the first line.
- [ ] Every fact has a `path:line` citation.
- [ ] Tests/history checked where relevant.
- [ ] Confidence stated with a reason; assumptions labelled.
- [ ] Open questions and risks listed.
- [ ] No edits; `git status` unchanged (no untracked scratch files left behind).

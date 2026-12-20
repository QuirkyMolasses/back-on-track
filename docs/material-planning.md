# Material totals and buffer comparisons

On each course page, **Lernmaterial im Überblick** provides compact **Gesamt / Total**, **Erledigt / Completed** and **Gewicht / Weight** controls for lectures, exercises, exercise sheets, tutorials and tutorial sheets. Full accessible input names are retained. The overview uses soft borderless tiles; explanations, repeated source labels and weighted-workload details are omitted from the default view. Open the **⋯** menu for a type to inspect its weighted workload or reset its counts/weight. Enter counts directly or use the plus/minus buttons. Completed counts accept decimals: 2.5 means two and a half units completed. Plus/minus changes progress by one unit, stopping at zero and the total. Totals remain whole numbers and cannot be lower than completed progress. The weight can also be fractional: one lecture weighted 2 contributes twice the workload of one sheet weighted 1. Changes save automatically. Empty or invalid drafts return to the saved value when focus leaves the field.

Manual totals and per-element weights work without imported files, categories or placeholder learning items. They remain authoritative when learning synchronization finds new materials. **Sync-Werte verwenden** in the type’s options menu removes that material type's manual total and completed-count overrides, returning to the observed materials and their saved item progress while retaining its weight. **Standardgewicht verwenden / Use default weight** removes only the type weight. Other types keep their settings. Daily file monitoring does not change learning totals or weights.

**Materialgruppen & Standardgewichte / Material groups & default weights** manages the groups for individual material entries. Named material groups such as Vorlesungen show and edit the same per-element weight as the overview. Other groups supply fallback weights. An individual entry's custom weight takes priority over its type weight, which takes priority over its group weight. Each type’s options menu shows its completed and total weighted workload when needed.

The course page omits the source, folder and individual learning-material cards. Edit totals, completed counts and weights in the overview. Optional **Materialgruppen bearbeiten / Edit material groups** retains group naming and default weights. Renaming a group to another material type adjusts affected aggregate counts. Existing item progress, partial completions, custom weights and import identities remain stored; removing these cards does not delete learning data or monitoring inventories.

Solutions and excluded materials do not enter observed learning counts or workload. Alternate representations of the same learning unit remain grouped. **Davon erledigt** includes stored partial progress as unit equivalents. Entering a completed count sets the exact progress for that type; linked entries are marked complete in order, with a fractional entry for any remainder. Partial progress contributes once to pace. Manual completed overrides represent the entire completed amount, including fractions.

## Calculation

All material types in a course use its existing start date and learning deadline. In exam mode, the deadline is the exam date minus buffer days. In track mode, enter **Lerndeadline / Learning deadline** directly in **Dein Lernplan / Your learning plan**. The date is saved automatically, stays fixed during synchronization and remains independent of the exam date and buffer. A date must be after the course start to be accepted by the input. Clearing the field restores the previous automatic rule: latest known material upload date plus follow-up days. Existing courses without a manual deadline retain that rule. Without uploads or an entered date, the deadline remains unknown. Entering manual counts does not invent an upload date.

For a valid interval of `D` calendar days:

```text
expected fraction = clamp((today − start date) / D, 0, 1)
type actual fraction = completed unit equivalents / total
days ahead = actual fraction × D − max(0, today − start date)
```

Positive values mean ahead; negative values mean behind. Each type gets its own count-based result. Relative per-element weights change the combined course result. Scaling every unit in a single-type course by the same weight leaves its percentage unchanged. Weight 0 excludes that type from pace unless an individual entry has a positive custom weight; its material counts are retained.

Course progress is `Σ(completed weighted workload) / Σ(total weighted workload)`. For example, 8 of 10 lectures at weight 2 and 2 of 10 sheets at weight 1 give `(8 × 2 + 2 × 1) / (10 × 2 + 10 × 1) = 60%`. Halfway through a 30-day plan that is 3 days ahead. With an explicit type weight, known entries retain their individual overrides and additional manually counted units use the selected type weight. A heavier individual entry does not increase the weight of all unimported units. Without an explicit type weight, legacy mean observed weights or group defaults remain effective; the fallback is 1. Manually overriding totals adjusts the workload instead of creating learning items.

Before the start date the expected progress bar is 0%; after the deadline it is 100%. The signed pace keeps counting elapsed days. A completed course three days past its learning deadline shows three days behind; an unfinished course adds those elapsed days to its remaining-work deficit. This applies to course totals, individual material types, overview buffer comparisons and recalculated historical pace. Zero totals, zero-weight workload, missing deadlines and invalid intervals do not produce invented day values. Dates use calendar-day arithmetic, including leap days and daylight-saving changes.

## Overview buffer comparisons

The overview contains **Your courses / Deine Kurse** and **Archived courses / Archivierte Kurse**, with a compact **Overall pace / Gesamtlage** above the course list. Courses appear as full-width rows separated by lines, without surrounding cards, covers or shadows. Each row keeps the completed and expected progress bars, its pace, learning deadline, material counts and editable ECTS. ECTS also remain editable on each course page. Stats and the import banner are removed.

The overall days ahead/behind use `Σ(course days ahead × ECTS) / Σ(included ECTS)`, calculated from the same buffer scenario as the rows. For example, 6 days ahead with 6 ECTS and 3 days behind with 3 ECTS give 3 days ahead overall. Changing a buffer or editing ECTS recalculates the total immediately. Missing ECTS or unavailable pace exclude a course and mark the result provisional; explicit 0 ECTS exclude it intentionally. An empty calculation stays unavailable rather than showing zero.

**Compare buffers / Puffer vergleichen** offers one week or a custom number of days before each exam, or before the first exam for all exam courses. Custom buffers accept whole numbers from 0 to 730. Each course row immediately recalculates its days ahead/behind, expected progress and learning deadline. Invalid or empty drafts keep the last valid calculation and reset on blur.

The first exam is the earliest saved exam date among active exam-mode courses, even if it has passed. Archived and stay-on-track courses do not supply that date. The shared target also applies to exam courses without their own exam date. Without any known exam date, the comparison stays unavailable. Targets on or before a course's start show an invalid planning interval instead of an invented pace. Stay-on-track courses retain their own learning deadline.

These are comparison scenarios: saved exam dates, course buffers and course-page plans stay intact. The selected option and custom days persist in this browser's local storage under `back-on-track:overview-buffer:v1`; they are not cloud-synchronized. Archived courses keep their progress and are excluded from comparisons.

## Storage and verification

Optional `Course.ects` and `Course.materialPlan` fields travel through automatic field-based saves, local recovery, cloud snapshots, JSON backups and reversible archives. Migration `202611010001_material_planning.sql` adds their database storage and extends the existing atomic save/load/archive functions. Older clients that omit these fields preserve newer saved settings. Apply this migration before deploying the new website and Worker. Extension 1.10.0 needs no upgrade for this feature.

The optional date `materialPlan.trackDeadline` uses the same existing JSON column as the counts and weights; null or absence selects the automatic track deadline. Calendar validation and the field-change API cover it. Editing counts or resetting a type preserves this date. No additional migration is required.

Per-element weights are optional `materialPlan[kind].weight` values from 0 to 10000. They use the existing JSON database column, so this update requires no additional migration. The website and Worker must be released together to accept weight edits and parse saved snapshots.

`tests/material-planning.test.ts` covers manual and synchronized totals, partials, weights, validation, calendar boundaries, missing data and exact ECTS calculations. `tests/exam-buffers.test.ts` and `tests/overview.test.tsx` cover buffer calculations, missing dates, independent track deadlines and saved comparison choices. `tests/material-planning-database.test.ts` runs the actual Worker against PostgreSQL, including migration execution, concurrent field edits, older clients, account isolation, archives and synchronization preservation. `tests/e2e/material-planning.spec.ts` checks desktop/mobile editing, buffer comparisons, immediate recalculation, invalid inputs and persistence through reloads.

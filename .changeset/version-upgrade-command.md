---
'cleanstack-generator': minor
---

Add `cleanstack upgrade` for changing a generated project's Java, Spring Boot,
and Angular versions.

The command detects current versions, previews the changes and breaking-change
warnings, updates project metadata and project-local configuration, and
regenerates affected files while preserving protected regions. Files that were
not edited since their previous render can be refreshed without `--force`, while
manual edits outside protected regions are preserved and reported. Use
`--dry-run` to preview the upgrade without writing files.

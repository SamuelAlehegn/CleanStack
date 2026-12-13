---
'cleanstack-generator': minor
---

Generate entity code with the project's selected Java, Spring Boot, and Angular
versions.

`cleanstack entity` and `cleanstack regenerate` now read the toolchain stored in
`.cleanstack/project.json`, apply versioned templates and partials, and keep
protected regions intact when the toolchain changes. Java 25 entity artifacts
use the module import instead of repeating `java.base` imports.

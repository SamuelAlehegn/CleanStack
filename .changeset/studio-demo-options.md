---
'cleanstack-generator': patch
---

Fix CleanStack Studio demo data to include the current migration and seed
defaults.

The bundled static demo now supplies `migrationTool`, `seed`, and `seedData`
fields for its sample projects and entities, matching the current configuration
schema.

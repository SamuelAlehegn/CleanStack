---
'cleanstack-generator': patch
---

Retry transient Maven wrapper downloads.

Generated `mvnw` and `mvnw.cmd` scripts now retry a failed Maven distribution
download up to three times before reporting an error. Set
`MVNW_DOWNLOAD_ATTEMPTS` to change the number of attempts. CI also caches the
Maven wrapper distribution and local repository so reruns do not repeat the
download.

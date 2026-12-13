---
'cleanstack-generator': minor
---

Generate Java 17/21/25-aware build files and language-level output.

Maven and Gradle builds now pin the compiler `release`, encoding, parameter
names, and JDK-compatible compiler tooling. Java 21+ output uses a sealed
greeting hierarchy with a pattern switch and enables virtual threads, while
Java 25 adds a module import and updates Docker images to the selected JDK.

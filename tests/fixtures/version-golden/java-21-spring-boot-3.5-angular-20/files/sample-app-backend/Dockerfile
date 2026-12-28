# syntax=docker/dockerfile:1

FROM gradle:8.14.3-jdk21-alpine AS build
USER root
WORKDIR /workspace

COPY settings.gradle.kts build.gradle.kts ./
RUN gradle --no-daemon --console=plain dependencies

COPY src ./src
RUN gradle --no-daemon --console=plain bootJar -x test

FROM eclipse-temurin:21-jre-alpine AS runtime
WORKDIR /app

RUN addgroup -S app && adduser -S app -G app
COPY --from=build /workspace/build/libs/*.jar app.jar
USER app

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
    CMD wget -qO- http://localhost:8080/actuator/health || exit 1

ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "app.jar"]
# <cleanstack:user-code id="docker.image.custom" checksum="sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855">
# </cleanstack:user-code>

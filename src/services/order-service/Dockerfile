# syntax=docker/dockerfile:1

# Build stage: dependency layer is cached until pom.xml changes.
FROM maven:3.9-eclipse-temurin-21-alpine AS build
WORKDIR /workspace

COPY .mvn .mvn
COPY mvnw pom.xml ./
RUN chmod +x mvnw && ./mvnw -B -q -DskipTests dependency:go-offline

COPY src src
RUN ./mvnw -B -DskipTests package

# Runtime stage: JRE 21, non-root, container-aware heap.
FROM eclipse-temurin:21-jre-alpine AS runtime

RUN addgroup -S app && adduser -S app -G app
WORKDIR /app

COPY --from=build /workspace/target/order-service-*.jar app.jar

USER app
EXPOSE 8084

# Actuator health (management.endpoints.web.exposure.include=health,info).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8084/actuator/health | grep -q '"status":"UP"' || exit 1

# Exec form: JVM receives SIGTERM directly. Add extra flags via JAVA_TOOL_OPTIONS.
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "/app/app.jar"]

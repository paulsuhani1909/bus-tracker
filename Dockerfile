# 1. Build the map page
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm install
COPY frontend/ ./
RUN npm run build

# 2. Build the server
FROM rust:1-slim-bookworm AS server
WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
RUN cargo build --release

# 3. A small image that only runs them
FROM debian:bookworm-slim
WORKDIR /app
COPY --from=server /app/target/release/bus-tracker /app/bus-tracker
COPY --from=web /web/dist /app/static
ENV STATIC_DIR=/app/static
# Hosting services set PORT themselves. This is the default for running it locally.
ENV PORT=3000
EXPOSE 3000
CMD ["/app/bus-tracker"]

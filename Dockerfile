# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS backend
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
ARG TARGETOS=linux
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags='-s -w' -o /out/ ./cmd/eir ./cmd/eir-backup

FROM alpine:3.23 AS pg17
RUN apk add --no-cache postgresql17-client

FROM alpine:3.23
RUN apk add --no-cache postgresql18-client ca-certificates tzdata wget poppler-utils libheif-tools font-dejavu font-noto-cjk && addgroup -S eir && adduser -S -G eir eir && mkdir -p /data/firmwares /data/documents /data/backups && chown -R eir:eir /data
LABEL org.opencontainers.image.source="https://github.com/cloverstd/Eir" org.opencontainers.image.licenses="GPL-3.0-only"
WORKDIR /app
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/licenses/eir/
COPY licenses/ /usr/share/licenses/eir/third-party/
COPY --from=pg17 /usr/libexec/postgresql17/pg_dump /usr/libexec/postgresql17/pg_restore /usr/libexec/postgresql17/
COPY --from=backend /out/ /usr/local/bin/
COPY --from=web /src/web/dist ./web/dist
USER eir
ENV EIR_BACKUP_DIR=/data/backups HTTP_ADDR=:8080 WEB_DIR=/app/web/dist FIRMWARE_DIR=/data/firmwares DOCUMENT_DIR=/data/documents TZ=Asia/Shanghai
EXPOSE 8080
ENTRYPOINT ["eir"]

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Protolog is a centralized logging system for distributed systems using Protocol Buffers (protobuf). It collects logs via ZMQ, stores them in SQLite, and provides a web-based GUI for real-time and historical log viewing.

## Build & Run Commands

```bash
# Generate Go + Python protobufs
make proto
make py-proto

# Build the collector binary
go build -o bin/log-collector ./cmd/log-collector

# Build the React web UI
cd ui/web && npm run build && cd ../..

# Run the collector (development)
./bin/log-collector -addr tcp://*:5556 -http-addr 100.79.103.43:8080

# Full installation (creates systemd service)
./install.sh /home/ec2-user/nimbus

# Service management
sudo systemctl start|stop|restart protolog-collector
sudo journalctl -u protolog-collector -f
```

## Querying Historical Logs

### Python CLI Tool (Preferred)

```bash
# List all topics
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --list-topics

# Get recent logs for a topic
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --topic HL_GATE --limit 100

# Search with multiple terms (AND logic)
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --topic HL_GATE --search BRETT fill --limit 500

# Time range filter (time only assumes today, UTC)
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --topic HL_GATE --start-time 05:45 --end-time 06:00

# With date
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --topic HL_GATE --start-time "2026-01-20 05:45" --end-time "2026-01-20 06:00"

# Compact view (token-efficient)
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --topic HL_GATE --compact --limit 200

# Save to file
uv run -m nimbus.scripts.protolog_query --base-url http://100.79.103.43:8080 --topic HL_GATE --search BCH --output /tmp/bch_logs.txt
```

### REST API Endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /api/topics` | List all known topics |
| `GET /api/logs/recent?topic=X&limit=N` | Recent logs from in-memory buffer |
| `GET /api/logs?start=ISO&end=ISO&topic=X` | Historical query from SQLite |
| `WS /ws/logs?topic=X` | Real-time WebSocket stream |

**Historical query parameters** (`/api/logs`):
- `start`, `end` (required): RFC3339 timestamps
- `topic`, `service`, `host`, `type` (optional, repeatable): multi-value filters
- `level` (optional, repeatable): integer or "LOG_LEVEL_INFO" / "INFO"
- `limit` (default 500, max 5000)
- `cursor`: pagination token from previous `next_cursor`

### Direct curl Examples

```bash
# List topics
curl http://100.79.103.43:8080/api/topics

# Recent logs (from memory)
curl "http://100.79.103.43:8080/api/logs/recent?topic=HL_GATE&limit=100"

# Historical query (from SQLite)
curl "http://100.79.103.43:8080/api/logs?start=2026-01-23T00:00:00Z&end=2026-01-23T12:00:00Z&topic=HL_GATE&limit=500"

# Multi-filter query
curl "http://100.79.103.43:8080/api/logs?start=...&end=...&topic=HL_GATE&topic=SINK_MAN&level=ERROR&level=WARN"
```

## Architecture

```
┌─────────────────────────────────┐
│    Nimbus Components            │
│  (ProtologClient via ZMQ PUB)   │
└──────────────┬──────────────────┘
               │ tcp://127.0.0.1:5556
               ▼
┌─────────────────────────────────┐
│      Log Collector (Go)         │
│  - ZMQ SUB socket (receives)    │
│  - In-memory ring buffers       │──► /api/logs/recent (fast)
│  - SQLite storage               │──► /api/logs (historical)
│  - WebSocket hub                │──► /ws/logs (real-time)
└──────────────┬──────────────────┘
               │ 100.79.103.43:8080
               ▼
┌─────────────────────────────────┐
│    React Web UI or CLI Tool     │
└─────────────────────────────────┘
```

### Key Components

| Component | Location | Purpose |
|-----------|----------|---------|
| **Collector** | `cmd/log-collector/main.go` | ZMQ SUB, HTTP/WS server, message routing |
| **Ring Buffers** | `internal/memory/ringbuffer.go` | Per-topic in-memory circular buffers (1000 logs each) |
| **SQLite Storage** | `internal/storage/sqlite.go` | Persistent log storage with indexed queries |
| **Proto Registry** | `internal/registry/registry.go` | Dynamic protobuf decoding for JSON rendering |
| **Python Client** | `python/protolog_client/client.py` | ZMQ PUB client for publishing logs |
| **Web UI** | `ui/web/src/App.tsx` | React frontend (live + history modes) |
| **Query Tool** | `nimbus/scripts/protolog_query.py` | CLI for token-efficient log queries |

### Storage

- **In-Memory**: Ring buffer per topic (default 1000 logs), serves `/api/logs/recent`
- **SQLite**: `protolog/data/protolog.db`, serves `/api/logs` historical queries
- **Indexes**: (service, timestamp), (host, timestamp), (type, timestamp), (level, timestamp)

### Proto Definitions

- `proto/logging/log_envelope.proto` - LogEnvelope message structure
- `schema.desc` - Compiled descriptor set for dynamic decoding

## Common Topics (Nimbus)

| Topic | Description |
|-------|-------------|
| `HL_GATE` | Hyperliquid executor (orders, fills, positions) |
| `POSITION_BUILDER_SINK_<SYMBOL>` | Position builder for specific symbol |
| `SINK_MAN` | Sink manager lifecycle |
| `SRC_MAN` | Source manager lifecycle |
| `elsa` | Elsa strategy logs |

## Python Client Usage

```python
from protolog_client import ProtologClient

client = ProtologClient(
    endpoint="tcp://127.0.0.1:5556",
    service="my-service",
    default_topic="my_topic",
    bind=False,  # connects to collector's SUB
)

# Log with protobuf payload
client.log("INFO", my_proto_msg, summary="Event description")

# Log without payload
client.log("WARN", summary="Warning message", topic="alerts")
```

## Development Notes

- UI builds to `ui/static/` which is served by Go at `/`
- Collector uses WAL mode for SQLite (good read/write concurrency)
- WebSocket hub drops slow clients to prevent backpressure
- Cursor pagination format: `eventTsMs:id` for stable pagination

#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/backend"
PORT="${1:-8000}"
echo "Starting First Takbir 40 Days on http://localhost:${PORT}/"
echo "Admin Panel available at http://localhost:${PORT}/admin/"
exec python3 server.py "$PORT"

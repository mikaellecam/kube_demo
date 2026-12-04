#!/bin/sh
# Fires N requests from one fake client IP and counts the answers.
# The limit is THROTTLE_IP_BURST (10) per 10 s per IP.
N=${1:-40}
for i in $(seq "$N"); do
  curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Forwarded-For: 203.0.113.7' http://127.0.0.1:8001/api/health
done | sort | uniq -c

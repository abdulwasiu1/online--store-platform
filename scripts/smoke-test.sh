#!/usr/bin/env sh
set -eu
url="${1:?usage: smoke-test.sh URL}"
curl --fail --silent --show-error --retry 5 --retry-delay 3 --max-time 15 "$url"


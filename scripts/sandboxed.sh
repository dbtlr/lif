#!/bin/sh
# Runs a command that can write files only in the temp directories, so a lif under test cannot
# change this machine's agent settings or a real board:
#
#   scripts/sandboxed.sh <command> [argument...]
#
# It guards against accidents, not against hostile code.
set -eu

if [ ! -x /usr/bin/sandbox-exec ]; then
  echo 'sandboxed.sh needs sandbox-exec, which only macOS has. The command did not run.' >&2
  exit 1
fi

# Not TMPDIR, which could name any folder. The sandbox compares real paths.
temp=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR)
temp=$(/bin/realpath "$temp")

exec /usr/bin/sandbox-exec -D "TEMP=$temp" -p '
  (version 1)
  (allow default)
  (deny file-write*)
  (allow file-write* (subpath (param "TEMP")) (subpath "/private/tmp") (subpath "/dev"))
' "$@"

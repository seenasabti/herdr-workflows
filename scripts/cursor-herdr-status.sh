#!/bin/sh
# Lets Cursor's CLI report its status to Herdr, as Claude Code and Codex do.
# Cursor runs this from ~/.cursor/hooks.json with the state to report: "idle"
# when a session starts or a turn stops, "working" when a prompt is submitted.
# In a Herdr terminal it writes Herdr's status report (OSC 7501); anywhere else
# it does nothing. Installed by scripts/install-cursor-hook.mjs.
state=$1
event=$(cat)
# A turn that stopped on an error is reported as one.
if [ "$state" = idle ]; then
  case "$event" in *'"status":"error"'*) state=error ;; esac
fi
if [ -n "$HC_TERMINAL_ID" ]; then
  # Cursor runs hooks without a controlling terminal, so /dev/tty is not
  # available: write to the terminal of the nearest parent process that has one.
  pid=$PPID
  while [ "${pid:-0}" -gt 1 ]; do
    tty=$(ps -o tty= -p "$pid" 2>/dev/null | tr -d ' ')
    case "$tty" in
      "" | "?" | "??") pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ') ;;
      *) printf '\033]7501;state=%s\007' "$state" > "/dev/$tty" 2>/dev/null; break ;;
    esac
  done
fi
# Cursor reads each hook's reply; a submitted prompt must be allowed to continue.
if [ "$1" = working ]; then echo '{"continue":true}'; else echo '{}'; fi

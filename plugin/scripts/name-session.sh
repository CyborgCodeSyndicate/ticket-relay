#!/bin/sh
# Reads a prompt as a hook gets it, as JSON. Only the first message of Ticket Relay has this line, and
# Ticket Relay leaves quotes and backslashes out of the title.
title=$(sed -nE 's/.*Ticket Relay session: (([^"\\]|\\u[0-9a-fA-F]{4})+)\\n.*/\1/p' | head -n 1)
[ -z "$title" ] || printf '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","sessionTitle":"%s"}}\n' "$title"

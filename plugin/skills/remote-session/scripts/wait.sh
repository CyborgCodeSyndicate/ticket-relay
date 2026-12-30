#!/bin/sh
# Waits for news from Ticket Relay without spending anything of the plan.
# Usage: wait.sh <news reference> <silence in seconds>
ref=$1
silence=$2
seen=/tmp/ticket-relay-seen
[ -f $seen ] || : > $seen
# It ends before the longest time limit of a background command, two hours.
end=$(( $(date +%s) + 7000 ))
while [ $(date +%s) -lt $end ]; do
  new=$(git ls-remote origin "$ref" | cut -f1)
  old=$(cat $seen)
  if [ -n "$new" ] && [ "$new" != "$old" ] && git fetch --quiet origin "$ref"; then
    git log --reverse --format=%B ${old:+$old..}$new
    echo "$new" > $seen
    exit 0
  fi
  sleep 10
done
if [ $(( $(date +%s) - $(stat -c %Y $seen 2>/dev/null || stat -f %m $seen) )) -gt "$silence" ]; then echo '{"text":"Ticket Relay is silent. Stop waiting and end your turn."}'
else echo 'Nothing yet. Run it again.'; fi

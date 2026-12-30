#!/bin/sh
# Waits for news from Ticket Relay without spending anything of the plan.
# Usage: wait.sh <news> <key> <silence in seconds>
ref=$1
key=$2
silence=$3
seen=/tmp/ticket-relay-seen
[ -f $seen ] || : > $seen
# It ends before the longest time limit of a background command, two hours.
end=$(( $(date +%s) + 7000 ))
while [ $(date +%s) -lt $end ]; do
  new=$(git ls-remote origin "$ref" | cut -f1)
  old=$(cat $seen)
  if [ -n "$new" ] && [ "$new" != "$old" ] && git fetch --quiet origin "$ref"; then
    for commit in $(git rev-list --reverse ${old:+$old..}$new); do
      git log -1 --format=%B $commit | tr -d '\n' | openssl enc -d -aes-256-cbc -pbkdf2 -a -A -pass "pass:$key"
      echo
    done
    echo "$new" > $seen
    exit 0
  fi
  sleep 10
done
if [ $(( $(date +%s) - $(stat -c %Y $seen 2>/dev/null || stat -f %m $seen) )) -gt "$silence" ]; then echo 'Ticket Relay is silent. Stop waiting and end your turn.'
else echo 'Nothing yet. Run it again.'; fi

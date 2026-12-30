#!/bin/sh
# Posts a message in the Slack channel, through Ticket Relay. The message comes from the standard input.
# Usage: say.sh <answers> <key> [last]
# A repository can be public, so the message is sealed. It travels as a branch, which Ticket Relay deletes at once.
sealed=$({ echo "${3:-more}"; cat; } | openssl enc -aes-256-cbc -pbkdf2 -a -A -pass "pass:$2") || exit 1
commit=$(git -c user.name='Ticket Relay' -c user.email=ticket-relay@localhost commit-tree -m '[skip ci]' -m "$sealed" "$(git mktree < /dev/null)") || exit 1
for try in 1 2 3 4; do
  git push --quiet origin "$commit:refs/heads/$1-$(date +%s)" && echo 'Posted.' && exit 0
  sleep 2
done
echo 'Not posted.' >&2
exit 1

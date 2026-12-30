#!/bin/sh
# Prepares a user of this machine for the agent `claude-app`: one user for each person. Safe to run again.
# Run it as that user:  sh setup-person.sh ANA_PETROVA https://github.com/acme/shop.git [more repositories]
# The first argument is the part of the email before the @, in capitals, everything but letters and digits as _.
set -eu
person=${1:?Name the person, such as ANA_PETROVA}
shift
case $person in *[!A-Z0-9_]*) echo "Not a person's id: $person" >&2; exit 2 ;; esac
[ "$(id -u)" != 0 ] || { echo 'Run it as the person'"'"'s own user, not as root.' >&2; exit 2; }

missing=
for name in node git tmux claude; do command -v "$name" >/dev/null || missing="$missing $name"; done
[ -z "$missing" ] || { echo "Install first:$missing" >&2; exit 1; }

home=${TICKET_RELAY_HOME:-$HOME/.ticket-relay}
mkdir -p "$home/repositories"
chmod 700 "$home"
echo "$person" > "$home/person"

folders=
for url in "$@"; do
  name=$(basename "$url" .git)
  owner=$(basename "$(dirname "$url")")
  folder=$home/repositories/$owner/$name
  [ -e "$folder/.git" ] || git clone "$url" "$folder"
  folders="$folders $folder"
done

echo
echo "This user is ready for $person. Two things only $person can do:"
echo
if claude auth status >/dev/null 2>&1; then echo '1. Signed in already. When does it end?   claude auth status --text'
else echo '1. Sign in, with the account whose app shows the sessions:   claude auth login'; fi
echo '2. In each repository, start Claude once, answer its questions, then leave with /exit:'
for folder in $folders; do echo "     cd $folder && claude --no-chrome --remote-control setup"; done
echo
echo "Then register GitHub runners as this user, one for each session at the same time, with the label"
echo "     ticket-relay-$(echo "$person" | tr 'A-Z_' 'a-z-')"

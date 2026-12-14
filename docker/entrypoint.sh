#!/bin/sh
# Started as root (compose.yaml sets `user: root`), this joins the groups that
# own the GPU's device files, so Quick Sync and VA-API work without looking up
# the host's render group id, then drops to uid 1000 for good. Started as any
# other user (the image default), it just runs the command.
set -eu

if [ "$(id -u)" != 0 ]; then
  exec "$@"
fi

uid=1000
gid=1000
groups="$gid"
for device in "${KINO_DRI_DIR:-/dev/dri}"/*; do
  [ -e "$device" ] || continue
  group="$(stat -c %g "$device")"
  case "$group" in 0 | "$gid") continue ;; esac
  case ",$groups," in *",$group,"*) ;; *) groups="$groups,$group" ;; esac
done

if ! setpriv --reuid="$uid" --regid="$gid" --groups="$groups" --inh-caps=-all true 2>/dev/null; then
  echo "kino: started as root but can't switch to uid $uid. Add 'cap_add: [SETUID, SETGID]' next to 'user: root', or remove 'user: root'." >&2
  exit 1
fi
[ "$groups" = "$gid" ] || echo "kino: joined the GPU's groups ($groups)." >&2
exec setpriv --reuid="$uid" --regid="$gid" --groups="$groups" --inh-caps=-all -- "$@"

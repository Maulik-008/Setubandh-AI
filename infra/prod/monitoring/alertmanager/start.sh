#!/bin/sh
# Alertmanager has no environment expansion: fill ${NAME} in the config from the environment into
# a file inside the container, then start it (M1-34). A missing variable stops the start.
set -eu
for name in ALERT_SMTP_HOST ALERT_SMTP_FROM ALERT_SMTP_USER ALERT_SMTP_PASS ALERT_EMAIL_TO; do
  eval "value=\${$name:-}"
  [ -n "$value" ] || { echo "start.sh: $name is not set" >&2; exit 1; }
done
umask 077
awk '{
  while (match($0, /\$\{[A-Z_]+\}/)) {
    name = substr($0, RSTART + 2, RLENGTH - 3)
    $0 = substr($0, 1, RSTART - 1) ENVIRON[name] substr($0, RSTART + RLENGTH)
  }
  print
}' /etc/alertmanager/alertmanager.yml > /tmp/alertmanager.yml
exec /bin/alertmanager --config.file=/tmp/alertmanager.yml --storage.path=/alertmanager "$@"

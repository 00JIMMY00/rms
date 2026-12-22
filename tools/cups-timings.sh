#!/bin/sh
# Read local CUPS history without fetching receipt titles, content or usernames.
set -eu
case ${1-} in
    ''|*[!a-zA-Z0-9_.-]*) echo "Usage: sh $0 QUEUE (see lpstat -p)" >&2; exit 2 ;;
esac
testfile=$(mktemp "${TMPDIR:-/tmp}/rms-ipp.XXXXXX")
trap 'rm -f "$testfile"' EXIT
cat > "$testfile" <<'IPP'
{
    OPERATION Get-Jobs
    GROUP operation-attributes-tag
    ATTR charset attributes-charset utf-8
    ATTR language attributes-natural-language en
    ATTR uri printer-uri $uri
    ATTR keyword which-jobs completed
    ATTR integer limit 20
    ATTR keyword requested-attributes job-id,job-state,time-at-creation,time-at-processing,time-at-completed
    STATUS successful-ok
    DISPLAY job-id
    DISPLAY job-state
    DISPLAY time-at-creation
    DISPLAY time-at-processing
    DISPLAY time-at-completed
}
IPP
jobs=$(ipptool -c "ipp://localhost/printers/$1" "$testfile")
printf '%s\n' "$jobs" | awk -F, '
function elapsed(a,b) {
    return a ~ /^[0-9]+$/ && b ~ /^[0-9]+$/ && a > 0 && b >= a ? b-a : "-"
}
BEGIN { print "Job   State       Queued(s)   Processing(s)   Total(s)" }
$1 ~ /^[0-9]+$/ {
    printf "%-5s %-11s %-11s %-15s %s\n", $1,$2,elapsed($3,$4),elapsed($4,$5),elapsed($3,$5)
}'

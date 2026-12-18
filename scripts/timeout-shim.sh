#!/bin/bash
# timeout — coreutils-compatible timeout shim for macOS (works without Homebrew).
# Why: every fleet agent calls `timeout 60 <cmd>`; macOS ships no `timeout`, so
# those calls died with "timeout: command not found" (5 in the 2026-10-28 audit)
# and agents burned turns on a missing binary instead of the real task.
# Install: sudo cp scripts/timeout-shim.sh /opt/homebrew/bin/timeout && chmod +x
# Exit 124 when the limit fires, like GNU timeout.
if [ "$#" -lt 2 ]; then
  echo "usage: timeout SECONDS command [args...]" >&2
  exit 125
fi
secs="$1"; shift
perl -e '
  my $secs = shift @ARGV;
  my $pid = fork();
  if (!defined $pid) { print STDERR "timeout: fork failed\n"; exit 125 }
  if (!$pid) { exec @ARGV; exit 127 }
  $SIG{ALRM} = sub {
    kill "TERM", $pid; sleep 2; kill "KILL", $pid;
    waitpid($pid, 0);
    exit 124;
  };
  alarm $secs;
  waitpid($pid, 0);
  my $status = $?;
  alarm 0;
  exit($status & 127 ? 128 + ($status & 127) : ($status >> 8));
' "$secs" "$@"

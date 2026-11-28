#!/usr/bin/env python3
"""Keep proof of fixture ownership in Chromium's group while any helper is alive."""
import os
import signal
import subprocess
import sys
import time


def own_group(group):
    # The owner must survive the graceful signal until every Chromium helper exits.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    null = os.open(os.devnull, os.O_RDWR)
    for fd in range(3):
        os.dup2(null, fd)
    # Do not retain the Playwright browser protocol pipes or any launcher descriptors.
    os.closerange(3, os.sysconf('SC_OPEN_MAX'))
    while os.getppid() == group:
        time.sleep(.25)
    owner = str(os.getpid())
    group_id = str(group)
    while True:
        try:
            processes = subprocess.check_output(
                ['ps', '-A', '-o', 'pid=', '-o', 'pgid=', '-o', 'state='],
                text=True, timeout=5, start_new_session=True,
                env={'PATH': os.defpath, 'LC_ALL': 'C'},
            )
            if not any(pid != owner and pgid == group_id and not state.startswith('Z')
                       for pid, pgid, state in map(str.split, processes.splitlines())):
                os._exit(0)
        except (OSError, subprocess.SubprocessError):
            pass
        time.sleep(.25)


group = os.getpid()
if os.getpgrp() != group or os.getsid(0) != group:
    raise RuntimeError('Chromium requires a dedicated process session')
browser = os.environ['RSS_WEB_MDM_CHROMIUM_EXECUTABLE']
if os.fork() == 0:
    own_group(group)
os.execv(browser, [browser, *sys.argv[1:]])

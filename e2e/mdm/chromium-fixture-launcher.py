#!/usr/bin/env python3
"""Register the Playwright-owned session before Chromium can fork any processes."""
import os
from pathlib import Path
import subprocess
import sys

pid = os.getpid()
if os.getpgrp() != pid or os.getsid(0) != pid:
    raise RuntimeError('Chromium requires a dedicated process session')
env = {**os.environ, 'LC_ALL': 'C', 'TZ': 'UTC'}
started = subprocess.check_output(['ps', '-p', str(pid), '-o', 'lstart='], env=env, text=True).strip()
record = Path(os.environ['RSS_WEB_MDM_CHROMIUM_GROUP'])
pending = record.with_suffix('.pending')
with pending.open('x') as output:
    output.write(f'{pid}\n{started}\n')
pending.replace(record)
browser = os.environ['RSS_WEB_MDM_CHROMIUM_EXECUTABLE']
os.execv(browser, [browser, *sys.argv[1:]])

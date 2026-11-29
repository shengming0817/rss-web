"""Recover an owned Chromium session, including helpers without its environment."""
import os
import re
import signal
import subprocess
import time

BROWSER_OWNER_ENV = 'RSS_WEB_MDM_BROWSER_OWNER'


def browser_groups(project):
    # Both BSD and procps ps append the process environment to command with BSD e.
    commands = subprocess.check_output(
        ['ps', 'eww', '-U', str(os.getuid()), '-o', 'pgid=', '-o', 'state=', '-o', 'command='],
        text=True, errors='replace', timeout=10,
    )
    owner = re.compile(r'(?<!\S)' + re.escape(f'{BROWSER_OWNER_ENV}={project}') + r'(?!\S)')
    live, owned = set(), set()
    for line in commands.splitlines():
        fields = line.split(maxsplit=2)
        if len(fields) != 3 or not fields[0].isdecimal() or fields[1].startswith('Z'):
            continue
        group = int(fields[0])
        if group <= 1:
            continue
        live.add(group)
        if owner.search(fields[2]):
            owned.add(group)
    return live, owned


def stop_browser(project):
    # Verify all live group members, including Chromium helpers with a stripped environment.
    groups = set()

    def update_groups():
        live, owned = browser_groups(project)
        groups.intersection_update(live)
        groups.update(owned)
        if os.getpgrp() in groups:
            raise ValueError('browser shares the cleanup process group')
        return owned

    def stopped():
        update_groups()
        return not groups

    for item in (signal.SIGTERM, signal.SIGKILL):
        owned = update_groups()
        if not groups:
            return
        for group in owned:
            try:
                os.killpg(group, item)
            except ProcessLookupError:
                continue
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if stopped():
                return
            time.sleep(.1)
    raise RuntimeError('Chromium cleanup unconfirmed')

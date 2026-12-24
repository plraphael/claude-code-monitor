"""monitor-sys for Linux: reads /proc. Its protocol is in helpers/README.md."""

import itertools
import json
import os
import re
import sys
import threading
import time

import lifeline

DISK_TIMEOUT = 2

# Ethernet, Wi-Fi and cellular, by the kernel's and systemd's names. Bridges,
# containers and tunnels would count the same bytes twice, as would VLANs ("eth0.10").
PHYSICAL_INTERFACE = re.compile(r'(en|eth|wl|ww)[^.]*$')

# Real devices a person never thinks of as a disk: snaps and boot partitions.
HIDDEN_DEVICE = re.compile(r'/dev/loop')
HIDDEN_MOUNT = re.compile(r'/(boot|efi)(/|$)')


def read(path):
    with open(path, encoding='utf-8', errors='surrogateescape') as file:
        return file.read()


def cpu_ticks(stat):
    """Busy and total ticks of all cores since boot, from /proc/stat."""
    # The guest columns after these are already counted in user and nice.
    user, nice, system, idle, iowait, irq, softirq, steal = map(int, stat.split()[1:9])
    busy = user + nice + system + irq + softirq + steal
    return busy, busy + idle + iowait


def memory(meminfo):
    size = {name: int(kib) * 1024 for name, kib in re.findall(r'^(\w+): +(\d+) kB$', meminfo, re.M)}
    return {
        'memUsed': size['MemTotal'] - size['MemAvailable'],
        'memTotal': size['MemTotal'],
        'swapUsed': size['SwapTotal'] - size['SwapFree'],
        'swapTotal': size['SwapTotal'],
    }


def net_bytes(net_dev):
    """Bytes received and sent since boot, from /proc/net/dev."""
    rx = tx = 0
    for line in net_dev.splitlines()[2:]:
        name, counters = line.split(':')
        if PHYSICAL_INTERFACE.match(name.strip()):
            fields = counters.split()
            rx += int(fields[0])
            tx += int(fields[8])
    return rx, tx


def local_mounts(mounts):
    """The (device, mount point) pairs worth showing, from /proc/self/mounts.
    Network shares and pseudo file systems have no /dev device; the root
    counts whatever it is on (an overlay in a container)."""
    for line in mounts.splitlines():
        device, mount = (re.sub(r'\\(\d{3})', lambda code: chr(int(code[1], 8)), field) for field in line.split()[:2])
        is_disk = device.startswith('/dev/') and not HIDDEN_DEVICE.match(device) and not HIDDEN_MOUNT.match(mount)
        if mount == '/' or is_disk:
            yield device, mount


class DiskReader:
    """Reads the disks on a thread of its own: one that hangs keeps that
    thread, and the next readings report it instead of starting another."""

    def __init__(self):
        self.thread = None
        self.disks = []
        self.error = None

    def read(self):
        if self.thread is None or not self.thread.is_alive():
            self.disks, self.error = [], None
            self.thread = threading.Thread(target=self._read_all, daemon=True)
            self.thread.start()
        self.thread.join(DISK_TIMEOUT)
        fields = {}
        if self.disks:
            # A copy: a slow thread may still be adding to its own.
            fields['disks'] = list(self.disks)
        if self.thread.is_alive():
            fields['diskError'] = 'a leitura passou de %d s' % DISK_TIMEOUT
        elif self.error:
            fields['diskError'] = self.error
        return fields

    def _read_all(self):
        try:
            seen = set()
            for device, mount in local_mounts(read('/proc/self/mounts')):
                # The same disk mounted again (a btrfs subvolume, a bind) says nothing
                # new, and a container's /etc/hosts is a mount that is no folder.
                if device in seen or not os.path.isdir(mount):
                    continue
                seen.add(device)
                self._read_one(mount)
        except (OSError, ValueError) as error:
            self.error = str(error)

    def _read_one(self, mount):
        try:
            stat = os.statvfs(mount)
        except OSError as error:
            self.error = str(error)
            return
        if stat.f_blocks > 0:
            self.disks.append({
                'name': os.path.basename(mount) or '/',
                'mount': mount,
                'used': (stat.f_blocks - stat.f_bfree) * stat.f_frsize,
                'total': stat.f_blocks * stat.f_frsize,
            })


def attempt(parse, path):
    """What `parse` makes of a file; None when it cannot be read or understood."""
    try:
        return parse(read(path))
    except (OSError, ValueError, KeyError, IndexError):
        return None


class Rates:
    """What is told as a change since the last reading: CPU share and network speed."""

    def __init__(self):
        self.last = self._sample()

    def read(self):
        before, now = self.last, self._sample()
        self.last = now
        fields = {}
        if before['cpu'] and now['cpu']:
            busy, total = (new - old for new, old in zip(now['cpu'], before['cpu']))
            if total > 0:
                fields['cpu'] = round(min(100, max(0, 100 * busy / total)), 1)
        if before['net'] and now['net']:
            seconds = now['at'] - before['at']
            # A counter that went backwards (an interface gone) reads as zero.
            rx, tx = (max(0, round((new - old) / seconds)) for new, old in zip(now['net'], before['net']))
            fields.update(rx=rx, tx=tx)
        return fields

    def _sample(self):
        return {
            'at': time.monotonic(),
            'cpu': attempt(cpu_ticks, '/proc/stat'),
            'net': attempt(net_bytes, '/proc/net/dev'),
        }


def main():
    interval, disks_every = float(sys.argv[1]), int(sys.argv[2])
    rates, disks = Rates(), DiskReader()
    for reading in itertools.count():
        lifeline.wait(interval)
        line = {**rates.read(), **(attempt(memory, '/proc/meminfo') or {})}
        if reading % disks_every == 0:
            line.update(disks.read())
        print(json.dumps(line), flush=True)


if __name__ == '__main__':
    main()

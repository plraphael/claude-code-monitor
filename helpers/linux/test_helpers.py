"""Run anywhere, with no sound card nor /proc: python3 -B helpers/linux/test_helpers.py"""

import importlib
import math
import threading
import unittest
from unittest import mock

from spectrum import Spectrum

machine = importlib.import_module('monitor-sys')

RATE = 48000
HOP = RATE // 30
SILENT_LINE = '0' * 16

MOUNTS = r"""
proc /proc proc rw 0 0
tmpfs /run tmpfs rw 0 0
/dev/nvme0n1p2 / btrfs rw,subvol=/root 0 0
/dev/nvme0n1p2 /home btrfs rw,subvol=/home 0 0
/dev/nvme0n1p1 /boot/efi vfat rw 0 0
/dev/loop3 /snap/core/1 squashfs ro 0 0
nas:/share /mnt/nas nfs4 rw 0 0
/dev/sda1 /media/pessoa/Meus\040dados fuseblk rw 0 0
""".strip()


def frames(frequency, count, amplitude=0.5):
    """`count` hops of a sine; at frequency 0, of silence."""
    wave = [amplitude * math.sin(2 * math.pi * frequency * n / RATE) for n in range(HOP * count)]
    return [wave[at:at + HOP] for at in range(0, len(wave), HOP)]


class SpectrumTest(unittest.TestCase):
    def test_a_sine_fills_its_own_band(self):
        for frequency, band in ((60, 0), (440, 6), (1000, 8), (5000, 13), (11000, 15)):
            spectrum = Spectrum(RATE)
            line = [spectrum.frame(hop) for hop in frames(frequency, 30)][-1]
            self.assertEqual(line.index('8'), band)
            self.assertLessEqual(sum(digit != '0' for digit in line), 2)

    def test_the_gain_makes_a_quiet_sound_as_tall(self):
        spectrum = Spectrum(RATE)
        self.assertIn('8', [spectrum.frame(hop) for hop in frames(1000, 10, amplitude=0.01)][-1])

    def test_silence_falls_by_a_fifth_each_frame(self):
        spectrum = Spectrum(RATE)
        for hop in frames(1000, 10):
            spectrum.frame(hop)
        heights = [spectrum.frame(hop)[8] for hop in frames(0, 14)]
        self.assertEqual(''.join(heights), '65433221111100')

    def test_silence_from_the_start_is_empty(self):
        spectrum = Spectrum(RATE)
        self.assertEqual({spectrum.frame(hop) for hop in frames(0, 3)}, {SILENT_LINE})


class MachineTest(unittest.TestCase):
    def test_cpu_leaves_waiting_out_of_busy_and_guest_out_of_both(self):
        self.assertEqual(machine.cpu_ticks('cpu  10 1 5 80 4 1 1 2 7 0\ncpu0 1 1 1 1\n'), (20, 104))

    def test_memory_does_not_count_the_file_cache(self):
        fields = machine.memory('MemTotal: 100 kB\nMemFree: 5 kB\nMemAvailable: 60 kB\nSwapTotal: 8 kB\nSwapFree: 6 kB\n')
        self.assertEqual(fields, {'memUsed': 40960, 'memTotal': 102400, 'swapUsed': 2048, 'swapTotal': 8192})

    def test_network_counts_only_physical_interfaces(self):
        names = ['lo', 'enp3s0', 'wlan0', 'eth0.10', 'docker0', 'veth1a', 'br-7', 'tun0', 'virbr0', 'wg0', 'tailscale0']
        rows = ['  %s: 100 1 0 0 0 0 0 0 7 1 0 0 0 0 0 0' % name for name in names]
        self.assertEqual(machine.net_bytes('\n'.join(['header', 'header', *rows])), (200, 14))

    def test_only_local_disks_are_shown(self):
        self.assertEqual([mount for _, mount in machine.local_mounts(MOUNTS)], ['/', '/home', '/media/pessoa/Meus dados'])

    def test_a_container_still_shows_its_root(self):
        self.assertEqual(list(machine.local_mounts('overlay / overlay rw 0 0')), [('overlay', '/')])

    def test_a_disk_that_hangs_is_reported_and_not_tried_twice(self):
        release = threading.Event()
        with mock.patch.object(machine, 'DISK_TIMEOUT', 0.05), \
                mock.patch.object(machine, 'read', return_value=MOUNTS), \
                mock.patch.object(machine.os.path, 'isdir', side_effect=lambda _: release.wait(5)):
            disks = machine.DiskReader()
            self.assertIn('diskError', disks.read())
            hung = disks.thread
            self.assertIn('diskError', disks.read())
            self.assertIs(disks.thread, hung)
            release.set()
            hung.join()


if __name__ == '__main__':
    unittest.main()

"""monitor-audio for Linux: what the default output plays, as a spectrum.
Its protocol is in helpers/README.md."""

import array
import os
import subprocess
import sys

import lifeline
from spectrum import BANDS, Spectrum

RATE = 48000
HOP_BYTES = RATE // 30 * 4  # 30 frames a second of 32-bit samples
STALLED = 0.2
SILENT_LINE = '0' * BANDS


def open_capture():
    """A child that writes mono 32-bit float samples to its standard output.
    parec comes first because it hears both PulseAudio and PipeWire;
    pw-record, PipeWire's own, is often the only one installed."""
    try:
        return start([
            'parec', '--device=@DEFAULT_MONITOR@', '--raw', '--format=float32le',
            '--rate=%d' % RATE, '--channels=1', '--latency-msec=30',
        ])
    except FileNotFoundError:
        usage = subprocess.run(['pw-record', '--help'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout
        # Newer versions write a header and big-endian samples without --raw; older ones do not know it.
        raw = ['--raw'] if b'--raw' in usage else []
        return start([
            'pw-record', *raw, '-P', '{ stream.capture.sink = true }', '--format', 'f32',
            '--rate', str(RATE), '--channels', '1', '--latency', '30ms', '-',
        ])


def start(argv):
    return subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def hops(capture):
    """The capture in steps of one frame, silent ones while it sends nothing. Ends with it."""
    source = capture.stdout.fileno()
    pending = b''
    while True:
        if lifeline.wait(STALLED, source):
            piece = os.read(source, 65536)
            if not piece:
                return
            pending += piece
        else:
            pending = bytes(HOP_BYTES)
        while len(pending) >= HOP_BYTES:
            yield array.array('f', pending[:HOP_BYTES])
            pending = pending[HOP_BYTES:]


def main():
    spectrum = Spectrum(RATE)
    last = SILENT_LINE
    with open_capture() as capture:
        try:
            for hop in hops(capture):
                line = spectrum.frame(hop)
                if line != SILENT_LINE or last != SILENT_LINE:
                    print(line, flush=True)
                last = line
        finally:
            capture.terminate()
        reason = capture.stderr.read().decode(errors='replace').strip().split('\n')[-1]
    sys.exit('monitor-audio: a captura de som parou: ' + reason)


if __name__ == '__main__':
    main()

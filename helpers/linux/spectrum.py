"""The spectrum analysis of helpers/README.md, in plain Python: no numpy, which
few distributions install. The transform is made of whole-list `map` calls,
which run in C, so a frame costs about a millisecond."""

import cmath
import math
from operator import add, itemgetter, mul, sub

BANDS = 16
SIZE = 4096
HALF = SIZE // 2
LOW_HZ, HIGH_HZ = 50, 12000
RANGE_DB = 30
FLOOR = 0.0005  # about -66 dBFS: the gain never goes past this
SILENCE = 1e-5
FALL = 0.8
GAIN_DECAY = 0.99

HANN = [0.5 - 0.5 * math.cos(2 * math.pi * n / SIZE) for n in range(SIZE)]


def _twiddles(size):
    """One list of factors per pass of `_fft`."""
    strides = [2 ** power for power in range(size.bit_length() - 1)]
    return [[cmath.exp(-2j * math.pi * (n // stride) * stride / size) for n in range(size // 2)] for stride in strides]


TWIDDLES = _twiddles(HALF)


def _fft(values):
    """The discrete Fourier transform of HALF complex values, in bit-reversed
    order. Every pass pairs the first half with the second and interleaves the results."""
    middle = len(values) // 2
    for factors in TWIDDLES:
        first, second = values[:middle], values[middle:]
        values[0::2] = map(add, first, second)
        values[1::2] = map(mul, map(sub, first, second), factors)
    return values


def _reversed(index):
    """Where `_fft` leaves the value of this frequency."""
    return int(format(index % HALF, 'b').zfill(HALF.bit_length() - 1)[::-1], 2)


class Spectrum:
    """Turns consecutive hops of mono samples (-1 to 1) into lines of 16 digits."""

    def __init__(self, rate):
        self.samples = [0.0] * SIZE
        self.peak = FLOOR
        self.shown = [0.0] * BANDS
        self.bands = []  # (first bin, bin past the last, boost)
        bin_hz = rate / SIZE
        edges = [LOW_HZ * (HIGH_HZ / LOW_HZ) ** (band / BANDS) for band in range(BANDS + 1)]
        for low, high in zip(edges, edges[1:]):
            first = max(1, math.floor(low / bin_hz))
            last = min(HALF, max(first + 1, math.ceil(high / bin_hz)))
            self.bands.append((first, last, math.sqrt(math.sqrt(low * high) / LOW_HZ)))  # +3 dB per octave

        bins = range(self.bands[-1][1])
        self._pick = itemgetter(*(_reversed(k) for k in bins))
        self._pick_mirrored = itemgetter(*(_reversed(-k) for k in bins))
        self._rotation = [-1j * cmath.exp(-2j * math.pi * k / SIZE) for k in bins]

    def frame(self, hop):
        """The line to draw once these samples have played."""
        self.samples = self.samples[len(hop):] + list(hop)
        self.peak = max(self.peak * GAIN_DECAY, FLOOR)
        levels = [0.0] * BANDS
        if max(map(abs, hop)) >= SILENCE:
            amplitudes = self._amplitudes()
            self.peak = max(self.peak, *amplitudes)
            levels = [self._height(amplitude) for amplitude in amplitudes]
        self.shown = [max(level, shown * FALL) for level, shown in zip(levels, self.shown)]
        return ''.join(str(int(height + 0.5)) for height in self.shown)

    def _height(self, amplitude):
        decibels = 20 * math.log10(max(amplitude, 1e-9) / self.peak)
        return max(0, 8 * (1 + decibels / RANGE_DB))

    def _amplitudes(self):
        """Each band's boosted level: about 1 for a full-scale sine in a one-bin band."""
        windowed = list(map(mul, self.samples, HANN))
        # Two real samples travel as one complex value, which halves the transform;
        # the mirrored frequencies then tell the two apart.
        halves = _fft(list(map(complex, windowed[0::2], windowed[1::2])))
        mirrored = list(map(complex.conjugate, self._pick_mirrored(halves)))
        direct = self._pick(halves)
        even = map(add, direct, mirrored)
        odd = map(mul, map(sub, direct, mirrored), self._rotation)
        magnitudes = list(map(abs, map(add, even, odd)))
        power = list(map(mul, magnitudes, magnitudes))
        # `magnitudes` is twice the transform, and the window halves a sine again.
        scale = SIZE / 2
        return [
            math.sqrt(sum(power[first:last]) / (last - first)) / scale * boost
            for first, last, boost in self.bands
        ]

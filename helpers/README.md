# Helpers

Each platform has a folder here with two programs. The mod starts them, reads
their standard output line by line, and knows nothing else about the platform
(`hooks/platform-<name>.ts` says how each is built and started).

Both must:

- flush every line as it is written;
- exit when standard input reaches end of file (the mod holds it open and
  passes `--stdin-lifeline`), when standard output closes, and when the parent
  process goes away, so none is ever left running;
- explain a failure in one line on standard error before exiting non-zero: the
  mod shows the last line in the pane and tries again every 30 s.

## monitor-sys

`monitor-sys <interval-seconds> <disks-every-n-readings> --stdin-lifeline`

One JSON object per line every `interval` seconds. A field that could not be
read is left out; the first line may come one interval after the start.

| Field | Meaning |
| --- | --- |
| `cpu` | Busy share of all cores since the last line, 0 to 100 |
| `memUsed`, `memTotal` | Bytes. Used is what applications hold, not file cache |
| `swapUsed`, `swapTotal` | Bytes |
| `rx`, `tx` | Bytes per second since the last line, physical interfaces only |
| `disks` | Every nth line: `[{ "name", "mount", "used", "total" }]`, bytes, local volumes a person would recognise |
| `diskError` | Why the disks could not be read; the other fields still come |

A disk read must never hold the line back: bound it (2 s) and count the
reading before trying it.

## monitor-audio

`monitor-audio --stdin-lifeline`

Listens to what the machine is playing (never the microphone) and prints one
line per frame, about 30 a second: 16 digits from `0` to `8`, one per band,
lows on the left. All zeros means silence; print it once a second at most, or
not at all.

The analysis, the same everywhere so the spectrum looks the same:

- bands spaced logarithmically from 50 Hz to 12 kHz, from a 4096-sample Hann window;
- a boost that grows with frequency, +3 dB per octave;
- automatic gain from the recent peak: it decays 0.99 per frame and has a floor, so silence never divides by zero;
- height in decibels, 30 dB below the peak being an empty bar;
- an immediate rise, and a fall of 0.8 per frame.

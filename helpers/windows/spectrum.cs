// The spectrum of helpers/README.md: samples in, a line of 16 digits per frame
// out. No Windows in it, so it can be tested anywhere.

using System;

namespace MonitorMod
{
    public sealed class Spectrum
    {
        const int Size = 4096, Bands = 16;
        const double LowHz = 50, HighHz = 12000;
        const double Floor = 0.0005; // about -66 dBFS: the gain never goes past this
        const double RangeDb = 30;
        const double SilentRms = 1e-5;

        /// <summary>Samples per frame: about 30 frames a second.</summary>
        public readonly int Hop;

        readonly Action<string> print;
        readonly double[] window = new double[Size];
        readonly double[] ring = new double[Size];
        readonly double[] real = new double[Size];
        readonly double[] imaginary = new double[Size];
        readonly int[] firstBin = new int[Bands];
        readonly int[] endBin = new int[Bands];
        readonly double[] boost = new double[Bands];
        readonly double[] shown = new double[Bands];
        int ringAt, sinceFrame;
        double frameEnergy, peak = Floor;

        public Spectrum(int sampleRate, Action<string> print)
        {
            this.print = print;
            Hop = Math.Max(256, sampleRate / 30);
            for (int index = 0; index < Size; index++) window[index] = 0.5 - 0.5 * Math.Cos(2 * Math.PI * index / Size);
            double binHz = sampleRate / (double)Size;
            for (int band = 0; band < Bands; band++)
            {
                double low = LowHz * Math.Pow(HighHz / LowHz, band / (double)Bands);
                double high = LowHz * Math.Pow(HighHz / LowHz, (band + 1) / (double)Bands);
                firstBin[band] = Math.Max(1, (int)Math.Floor(low / binHz));
                endBin[band] = Math.Min(Size / 2, Math.Max(firstBin[band] + 1, (int)Math.Ceiling(high / binHz)));
                boost[band] = Math.Sqrt(Math.Sqrt(low * high) / LowHz); // +3 dB per octave
            }
        }

        /// <summary>Takes interleaved samples, mixed to mono, and prints a line for each frame they complete.</summary>
        public void Take(float[] samples, int channels)
        {
            for (int at = 0; at + channels <= samples.Length; at += channels)
            {
                double mono = 0;
                for (int channel = 0; channel < channels; channel++) mono += samples[at + channel];
                mono /= channels;
                ring[ringAt] = mono;
                ringAt = (ringAt + 1) % Size;
                frameEnergy += mono * mono;
                if (++sinceFrame == Hop) EndFrame();
            }
        }

        void EndFrame()
        {
            bool isSilent = Math.Sqrt(frameEnergy / Hop) < SilentRms;
            sinceFrame = 0;
            frameEnergy = 0;

            double[] levels = isSilent ? new double[Bands] : Amplitudes();
            double loudest = 0;
            foreach (double level in levels) loudest = Math.Max(loudest, level);
            peak = Math.Max(Math.Max(peak * 0.99, loudest), Floor);

            var line = new char[Bands];
            for (int band = 0; band < Bands; band++)
            {
                double db = 20 * Math.Log10(Math.Max(levels[band], 1e-9) / peak);
                double height = Math.Min(8, Math.Max(0, (db + RangeDb) / RangeDb * 8));
                shown[band] = Math.Max(height, shown[band] * 0.8);
                line[band] = (char)('0' + (int)(shown[band] + 0.5));
            }
            print(new string(line));
        }

        /// <summary>Each band's boosted amplitude over the window: a full-scale sine reads about 1.</summary>
        double[] Amplitudes()
        {
            for (int index = 0; index < Size; index++)
            {
                real[index] = ring[(ringAt + index) % Size] * window[index]; // the oldest sample first
                imaginary[index] = 0;
            }
            Transform(real, imaginary);
            var amplitudes = new double[Bands];
            for (int band = 0; band < Bands; band++)
            {
                double power = 0;
                for (int bin = firstBin[band]; bin < endBin[band]; bin++)
                {
                    power += real[bin] * real[bin] + imaginary[bin] * imaginary[bin];
                }
                amplitudes[band] = Math.Sqrt(power / (endBin[band] - firstBin[band])) / (Size / 4) * boost[band];
            }
            return amplitudes;
        }

        /// <summary>The radix-2 FFT, in place; the length is a power of two.</summary>
        static void Transform(double[] real, double[] imaginary)
        {
            int length = real.Length;
            for (int index = 1, mirror = 0; index < length; index++)
            {
                int bit = length >> 1;
                for (; (mirror & bit) != 0; bit >>= 1) mirror ^= bit;
                mirror ^= bit;
                if (index < mirror)
                {
                    double swap = real[index]; real[index] = real[mirror]; real[mirror] = swap;
                    swap = imaginary[index]; imaginary[index] = imaginary[mirror]; imaginary[mirror] = swap;
                }
            }
            for (int half = 1; half < length; half *= 2)
            {
                for (int offset = 0; offset < half; offset++)
                {
                    double angle = -Math.PI * offset / half;
                    double cos = Math.Cos(angle), sin = Math.Sin(angle);
                    for (int low = offset; low < length; low += 2 * half)
                    {
                        int high = low + half;
                        double re = real[high] * cos - imaginary[high] * sin;
                        double im = real[high] * sin + imaginary[high] * cos;
                        real[high] = real[low] - re;
                        imaginary[high] = imaginary[low] - im;
                        real[low] += re;
                        imaginary[low] += im;
                    }
                }
            }
        }
    }
}

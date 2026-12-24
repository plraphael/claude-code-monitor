// monitor-audio: listens to what the default output device plays (WASAPI in
// loopback mode, never the microphone) and prints its spectrum.
//
// Loopback hands over nothing while nothing plays: silence is then fed in its
// place, so the bars fall. When the default output changes it moves there.

using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace MonitorMod
{
    static class AudioReader
    {
        const int DeviceInvalidated = unchecked((int)0x88890004); // AUDCLNT_E_DEVICE_INVALIDATED
        const int NotFound = unchecked((int)0x80070490);          // ERROR_NOT_FOUND

        static readonly Stopwatch sincePrinted = Stopwatch.StartNew();
        static string lastLine;

        public static void Run()
        {
            var devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            while (true)
            {
                try
                {
                    ListenToDefault(devices);
                }
                catch (COMException error)
                {
                    // Unplugged, or its format changed: listen again to what is the default now.
                    if (error.ErrorCode == NotFound) throw new InvalidOperationException("no default output device");
                    if (error.ErrorCode != DeviceInvalidated)
                    {
                        throw new InvalidOperationException("could not listen to the default output (0x" + error.ErrorCode.ToString("X8") + ")");
                    }
                }
                Thread.Sleep(1000); // Windows takes a moment to settle on another device
            }
        }

        /// <summary>Prints the default output's spectrum until another device takes its place.</summary>
        static void ListenToDefault(IMMDeviceEnumerator devices)
        {
            var device = DefaultOutput(devices);
            string id = IdOf(device);
            var loopback = new Loopback(device);
            var spectrum = new Spectrum(loopback.SampleRate, Print);
            var silence = new float[spectrum.Hop];
            var sinceSound = Stopwatch.StartNew();
            var sinceCheck = Stopwatch.StartNew();
            while (true)
            {
                bool isIdle = sinceSound.ElapsedMilliseconds > 200;
                Thread.Sleep(isIdle ? 33 : 10);
                if (loopback.Drain(spectrum)) sinceSound.Restart();
                else if (isIdle) spectrum.Take(silence, 1);

                if (sinceCheck.ElapsedMilliseconds < 1000) continue;
                sinceCheck.Restart();
                if (DefaultId(devices) == id) continue;
                loopback.Stop();
                return;
            }
        }

        static IMMDevice DefaultOutput(IMMDeviceEnumerator devices)
        {
            const int Render = 0, Multimedia = 1;
            IMMDevice device;
            devices.GetDefaultAudioEndpoint(Render, Multimedia, out device);
            return device;
        }

        static string DefaultId(IMMDeviceEnumerator devices)
        {
            var device = DefaultOutput(devices);
            string id = IdOf(device);
            Marshal.ReleaseComObject(device); // asked every second: not left for the collector
            return id;
        }

        static string IdOf(IMMDevice device)
        {
            string id;
            device.GetId(out id);
            return id;
        }

        /// <summary>Silence once a second at most.</summary>
        static void Print(string line)
        {
            bool isSilentAgain = line == lastLine && line.Trim('0').Length == 0;
            if (isSilentAgain && sincePrinted.ElapsedMilliseconds < 1000) return;
            lastLine = line;
            sincePrinted.Restart();
            Output.Line(line);
        }
    }

    /// <summary>A stream of what one output device plays.</summary>
    sealed class Loopback
    {
        const int Shared = 0;                 // AUDCLNT_SHAREMODE_SHARED
        const int LoopbackFlag = 0x00020000;  // AUDCLNT_STREAMFLAGS_LOOPBACK
        const int SilentFlag = 2;             // AUDCLNT_BUFFERFLAGS_SILENT
        const int InProcess = 1;              // CLSCTX_INPROC_SERVER
        const long BufferTicks = 2000000;     // 200 ms, in units of 100 ns

        public readonly int SampleRate;
        readonly int channels;
        readonly IAudioClient client;
        readonly IAudioCaptureClient capture;

        public Loopback(IMMDevice device)
        {
            object service;
            Guid wanted = typeof(IAudioClient).GUID;
            device.Activate(ref wanted, InProcess, IntPtr.Zero, out service);
            client = (IAudioClient)service;

            IntPtr format;
            client.GetMixFormat(out format);
            try
            {
                RequireFloat(format);
                channels = Marshal.ReadInt16(format, 2);
                SampleRate = Marshal.ReadInt32(format, 4);
                client.Initialize(Shared, LoopbackFlag, BufferTicks, 0, format, IntPtr.Zero);
            }
            finally
            {
                Marshal.FreeCoTaskMem(format);
            }

            wanted = typeof(IAudioCaptureClient).GUID;
            client.GetService(ref wanted, out service);
            capture = (IAudioCaptureClient)service;
            client.Start();
        }

        /// <summary>Hands over what has played since the last call; false when nothing did.</summary>
        public bool Drain(Spectrum spectrum)
        {
            bool hasSound = false;
            int frames;
            capture.GetNextPacketSize(out frames);
            while (frames > 0)
            {
                IntPtr data;
                int flags;
                long devicePosition, clockPosition;
                capture.GetBuffer(out data, out frames, out flags, out devicePosition, out clockPosition);
                var samples = new float[frames * channels];
                if ((flags & SilentFlag) == 0) Marshal.Copy(data, samples, 0, samples.Length);
                capture.ReleaseBuffer(frames);
                spectrum.Take(samples, channels);
                hasSound = true;
                capture.GetNextPacketSize(out frames);
            }
            return hasSound;
        }

        public void Stop()
        {
            client.Stop();
        }

        /// <summary>
        /// The shared mix is 32-bit float on every known Windows; anything else is refused, not misread.
        /// Offsets are WAVEFORMATEX's and, past 18, WAVEFORMATEXTENSIBLE's.
        /// </summary>
        static void RequireFloat(IntPtr format)
        {
            const ushort Float = 3, Extensible = 0xFFFE;
            int tag = (ushort)Marshal.ReadInt16(format, 0);
            int bits = Marshal.ReadInt16(format, 14);
            if (tag == Extensible) tag = Marshal.ReadInt32(format, 24); // the subformat's first field
            if (tag != Float || bits != 32)
            {
                throw new NotSupportedException("unexpected sound format: tag " + tag + ", " + bits + " bits");
            }
        }
    }

    // Core Audio's interfaces (mmdeviceapi.h, audioclient.h). A COM call goes by
    // the method's place in the list: every method up to the last one used is
    // here, in the headers' order.

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints(int flow, int stateMask, out IntPtr devices);
        void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        void Activate(ref Guid wanted, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object service);
        void OpenPropertyStore(int access, out IntPtr properties);
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        void Initialize(int shareMode, int flags, long buffer, long period, IntPtr format, IntPtr session);
        void GetBufferSize(out int frames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out int frames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long usual, out long shortest);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr handle);
        void GetService(ref Guid wanted, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        void GetBuffer(out IntPtr data, out int frames, out int flags, out long devicePosition, out long clockPosition);
        void ReleaseBuffer(int frames);
        void GetNextPacketSize(out int frames);
    }
}

// What the readers share: the way in, lines out, and an end tied to the mod's.

using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MonitorMod
{
    public static class Program
    {
        /// <summary>Runs the reader the first argument names; the process ends here, not in the script.</summary>
        public static void Main(string[] args)
        {
            string reader = args.Length > 0 ? args[0] : "";
            try
            {
                Lifeline.Watch(Array.IndexOf(args, "--stdin-lifeline") >= 0);
                switch (reader)
                {
                    case "monitor-sys": MachineReader.Run(args); break;
                    case "monitor-audio": AudioReader.Run(); break;
                    default: throw new ArgumentException("no such reader");
                }
            }
            catch (Exception error)
            {
                Output.Complain(reader + ": " + error.GetBaseException().Message);
                Lifeline.End(1);
            }
        }
    }

    static class Output
    {
        const int StdOutput = -11;
        static readonly IntPtr Stdout = GetStdHandle(StdOutput);

        /// <summary>
        /// Writes one line, or ends the process when nobody reads it any more.
        /// Straight to the handle: .NET Framework's streams report a closed pipe as success.
        /// </summary>
        public static void Line(string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text + "\n");
            int written;
            if (!WriteFile(Stdout, bytes, bytes.Length, out written, IntPtr.Zero)) Lifeline.End(0);
        }

        /// <summary>One line on standard error, in UTF-8 whatever the console's code page.</summary>
        public static void Complain(string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text.Replace("\r", "").Replace('\n', ' ') + "\n");
            Console.OpenStandardError().Write(bytes, 0, bytes.Length);
        }

        [DllImport("kernel32.dll")]
        static extern IntPtr GetStdHandle(int which);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool WriteFile(IntPtr file, byte[] bytes, int count, out int written, IntPtr overlapped);
    }

    /// <summary>
    /// Ends the process with the mod. Each wait blocks a thread of its own, so none delays a reading.
    /// Started only once everything is compiled: a child process (the compiler) that inherits
    /// a standard input being read could hang on it.
    /// </summary>
    static class Lifeline
    {
        /// <summary>
        /// Ends the process at once. An orderly exit could wait for the thread that reads standard
        /// input, and there is nothing to put in order: the system takes the sound stream back.
        /// </summary>
        public static void End(int code)
        {
            TerminateProcess(GetCurrentProcess(), (uint)code);
        }

        public static void Watch(bool isStdinHeld)
        {
            if (isStdinHeld) EndAfter(StdinCloses);
            EndAfter(ParentExits);
        }

        static void EndAfter(Action wait)
        {
            var thread = new Thread(() =>
            {
                // A wait that cannot be made ends nothing: the others still stand.
                try { wait(); } catch (Exception) { return; }
                End(0);
            });
            thread.IsBackground = true;
            thread.Start();
        }

        static void StdinCloses()
        {
            var stdin = Console.OpenStandardInput();
            var buffer = new byte[64];
            while (stdin.Read(buffer, 0, buffer.Length) > 0) { }
        }

        static void ParentExits()
        {
            var info = new ProcessBasicInformation();
            int length;
            int status = NtQueryInformationProcess(GetCurrentProcess(), 0, ref info, Marshal.SizeOf(info), out length);
            if (status != 0) throw new InvalidOperationException("no parent to watch");
            Process.GetProcessById(info.ParentId.ToInt32()).WaitForExit();
        }

        [StructLayout(LayoutKind.Sequential)]
        struct ProcessBasicInformation
        {
            public IntPtr ExitStatus, Peb, AffinityMask, BasePriority, ProcessId, ParentId;
        }

        [DllImport("ntdll.dll")]
        static extern int NtQueryInformationProcess(
            IntPtr process, int kind, ref ProcessBasicInformation info, int size, out int length);

        [DllImport("kernel32.dll")]
        static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll")]
        static extern bool TerminateProcess(IntPtr process, uint code);
    }
}

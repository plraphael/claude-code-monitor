// monitor-sys: this machine's CPU, memory, page file, network and disks, one
// JSON line per reading. Straight from the Windows API: performance counters
// have translated names, and WMI costs far more per reading.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MonitorMod
{
    static class MachineReader
    {
        /// <param name="args">The reader's name, the interval in seconds, and how many readings make a disk one.</param>
        public static void Run(string[] args)
        {
            var interval = TimeSpan.FromSeconds(double.Parse(args[1], CultureInfo.InvariantCulture));
            int disksEvery = int.Parse(args[2], CultureInfo.InvariantCulture);
            var sources = new Func<string>[] { new CpuMeter().Read, Memory.Read, PageFile.Read, new NetworkMeter().Read };

            for (int reading = 0; ; reading++)
            {
                var fields = new List<string>();
                foreach (var source in sources) fields.Add(Attempt(source));
                if (reading % disksEvery == 0) fields.Add(Disks.Read());
                fields.RemoveAll(string.IsNullOrEmpty);
                Output.Line("{" + string.Join(",", fields.ToArray()) + "}");
                Thread.Sleep(interval);
            }
        }

        /// <summary>A source that fails leaves its field out of the line, and the others in.</summary>
        static string Attempt(Func<string> source)
        {
            try { return source(); } catch (Exception) { return null; }
        }
    }

    /// <summary>JSON by hand: the same in every culture, where some write 1,5 for 1.5.</summary>
    static class Json
    {
        public static string Field(string name, double value)
        {
            return Text(name) + ":" + value.ToString("0.#", CultureInfo.InvariantCulture);
        }

        public static string Text(string value)
        {
            var text = new StringBuilder("\"");
            foreach (char one in value)
            {
                if (one == '"' || one == '\\') text.Append('\\').Append(one);
                else if (one < ' ') text.Append(' ');
                else text.Append(one);
            }
            return text.Append('"').ToString();
        }
    }

    sealed class CpuMeter
    {
        long lastIdle, lastTotal;

        public string Read()
        {
            long idle, kernel, user;
            if (!GetSystemTimes(out idle, out kernel, out user)) throw new Win32Exception();
            long total = kernel + user; // the kernel's time includes the idle one
            double idleShare = (idle - lastIdle) / (double)(total - lastTotal);
            bool isFirst = lastTotal == 0;
            lastIdle = idle;
            lastTotal = total;
            return isFirst ? null : Json.Field("cpu", 100 * Math.Min(1, Math.Max(0, 1 - idleShare)));
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    }

    static class Memory
    {
        /// <summary>Used as the Task Manager counts it: what is available includes the file cache.</summary>
        public static string Read()
        {
            var status = new MemoryStatus();
            status.Length = (uint)Marshal.SizeOf(status);
            if (!GlobalMemoryStatusEx(ref status)) throw new Win32Exception();
            return Json.Field("memUsed", status.TotalPhysical - status.AvailablePhysical)
                + "," + Json.Field("memTotal", status.TotalPhysical);
        }

        /// <summary>MEMORYSTATUSEX.</summary>
        [StructLayout(LayoutKind.Sequential)]
        struct MemoryStatus
        {
            public uint Length, Load;
            public ulong TotalPhysical, AvailablePhysical, TotalCommit, AvailableCommit;
            public ulong TotalVirtual, AvailableVirtual, AvailableExtendedVirtual;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
    }

    static class PageFile
    {
        public static string Read()
        {
            double used = 0, total = 0;
            PageFileCallback add = delegate(IntPtr context, ref PageFileInformation file, IntPtr name)
            {
                used += file.InUse.ToUInt64();
                total += file.Total.ToUInt64();
                return true;
            };
            if (!EnumPageFilesW(add, IntPtr.Zero)) throw new Win32Exception();
            int page = Environment.SystemPageSize;
            return Json.Field("swapUsed", used * page) + "," + Json.Field("swapTotal", total * page);
        }

        /// <summary>ENUM_PAGE_FILE_INFORMATION, in pages.</summary>
        [StructLayout(LayoutKind.Sequential)]
        struct PageFileInformation
        {
            public uint Size, Reserved;
            public UIntPtr Total, InUse, Peak;
        }

        [return: MarshalAs(UnmanagedType.Bool)]
        delegate bool PageFileCallback(IntPtr context, ref PageFileInformation file, IntPtr name);

        [DllImport("psapi.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool EnumPageFilesW(PageFileCallback callback, IntPtr context);
    }

    sealed class NetworkMeter
    {
        readonly Stopwatch sinceLast = new Stopwatch();
        ulong lastIn, lastOut;

        public string Read()
        {
            ulong bytesIn = 0, bytesOut = 0;
            foreach (var row in PhysicalInterfaces())
            {
                bytesIn += row.InOctets;
                bytesOut += row.OutOctets;
            }
            bool isFirst = !sinceLast.IsRunning;
            double seconds = sinceLast.Elapsed.TotalSeconds;
            string fields = isFirst
                ? null
                : Json.Field("rx", Rate(lastIn, bytesIn, seconds)) + "," + Json.Field("tx", Rate(lastOut, bytesOut, seconds));
            lastIn = bytesIn;
            lastOut = bytesOut;
            sinceLast.Restart();
            return fields;
        }

        /// <summary>A sum that went backwards (an adapter reset or removed) reads as zero.</summary>
        static double Rate(ulong before, ulong now, double seconds)
        {
            return now < before ? 0 : Math.Round((now - before) / seconds);
        }

        /// <summary>
        /// The adapters that are hardware: not loopback, a tunnel, a Hyper-V or WSL switch, nor a
        /// filter over an adapter, which counts its bytes again. Those that are down stay in, or one
        /// coming up would add all its past bytes at once.
        /// </summary>
        static List<InterfaceRow> PhysicalInterfaces()
        {
            IntPtr table;
            int error = GetIfTable2(out table);
            if (error != 0) throw new Win32Exception(error);
            try
            {
                var rows = new List<InterfaceRow>();
                int count = Marshal.ReadInt32(table);
                for (int index = 0; index < count; index++)
                {
                    var at = new IntPtr(table.ToInt64() + FirstRow + (long)index * InterfaceRow.Bytes);
                    var row = (InterfaceRow)Marshal.PtrToStructure(at, typeof(InterfaceRow));
                    if ((row.Flags & (Hardware | Filter)) == Hardware) rows.Add(row);
                }
                return rows;
            }
            finally
            {
                FreeMibTable(table);
            }
        }

        const int FirstRow = 8; // after the count, padded to the rows' alignment
        const byte Hardware = 1, Filter = 2;

        /// <summary>The fields read here of MIB_IF_ROW2 (netioapi.h), laid out alike on 32 and 64 bits.</summary>
        [StructLayout(LayoutKind.Explicit, Size = InterfaceRow.Bytes)]
        struct InterfaceRow
        {
            public const int Bytes = 1352;
            [FieldOffset(1152)] public byte Flags;
            [FieldOffset(1208)] public ulong InOctets;
            [FieldOffset(1280)] public ulong OutOctets;
        }

        [DllImport("iphlpapi.dll")]
        static extern int GetIfTable2(out IntPtr table);

        [DllImport("iphlpapi.dll")]
        static extern void FreeMibTable(IntPtr table);
    }

    static class Disks
    {
        const int TimeoutMs = 2000;
        static Thread reader;

        /// <summary>The fixed disks, read on a thread of their own and waited for a limited time.</summary>
        public static string Read()
        {
            // One stuck thread is enough: no other joins it.
            if (reader != null && reader.IsAlive) return Error("the last disk read is still stuck");
            string fields = null;
            reader = new Thread(() =>
            {
                try { fields = List(); } catch (Exception error) { fields = Error(error.Message); }
            });
            reader.IsBackground = true;
            reader.Start();
            return reader.Join(TimeoutMs) ? fields : Error("disk read took over 2 s");
        }

        static string Error(string why)
        {
            return "\"diskError\":" + Json.Text(why);
        }

        static string List()
        {
            var disks = new List<string>();
            foreach (var drive in DriveInfo.GetDrives())
            {
                // The type comes first: it is known without touching a drive, which a lost network one would hold.
                if (drive.DriveType != DriveType.Fixed) continue;
                try
                {
                    disks.Add("{\"name\":" + Json.Text(drive.Name.TrimEnd('\\')) + ",\"mount\":" + Json.Text(drive.Name)
                        + "," + Json.Field("used", drive.TotalSize - drive.TotalFreeSpace)
                        + "," + Json.Field("total", drive.TotalSize) + "}");
                }
                catch (IOException) { } // locked or not formatted: nothing to show
                catch (UnauthorizedAccessException) { }
            }
            return "\"disks\":[" + string.Join(",", disks.ToArray()) + "]";
        }
    }
}

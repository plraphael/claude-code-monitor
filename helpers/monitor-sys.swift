// monitor-sys: reads this Mac's CPU, memory, swap, network and disks, and
// prints one JSON line per reading on stdout, for the "monitor" mod.
//
// Usage: monitor-sys [interval-seconds] [disk-every-n-readings] [--stdin-lifeline]
//        defaults: 3 and 10 (so disks every 30 s). With --stdin-lifeline it
//        also exits when its standard input closes (the mod holds it open).
//
// It never blocks on a disk: getfsstat runs with MNT_NOWAIT on a queue of its
// own, with a time limit, and a failure there only sets "diskError".
// It exits by itself when its parent goes away (reparented to launchd) or
// when stdout is closed, so it is never left orphaned.

import Darwin
import Dispatch
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)
signal(SIGPIPE, SIG_IGN)

let flags = CommandLine.arguments.dropFirst().filter { $0.hasPrefix("--") }
let args = [CommandLine.arguments[0]] + CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("--") }
let interval = max(0.5, Double(args.count > 1 ? args[1] : "3") ?? 3)
let diskEvery = max(1, Int(args.count > 2 ? args[2] : "10") ?? 10)
let parentAtStart = getppid()

if flags.contains("--stdin-lifeline") {
    // The mod keeps our stdin open; end of file means it let go of us.
    Thread.detachNewThread {
        var byte: UInt8 = 0
        while read(STDIN_FILENO, &byte, 1) > 0 {}
        exit(0)
    }
}

// MARK: CPU

struct CpuTicks { var busy: UInt64; var total: UInt64 }

func readCpuTicks() -> CpuTicks? {
    var info = host_cpu_load_info()
    var count = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info>.stride / MemoryLayout<integer_t>.stride)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, $0, &count)
        }
    }
    guard result == KERN_SUCCESS else { return nil }
    let user = UInt64(info.cpu_ticks.0), system = UInt64(info.cpu_ticks.1)
    let idle = UInt64(info.cpu_ticks.2), nice = UInt64(info.cpu_ticks.3)
    return CpuTicks(busy: user + system + nice, total: user + system + idle + nice)
}

// MARK: Memory and swap

let pageSize = UInt64(vm_kernel_page_size)

func sysctlUInt64(_ name: String) -> UInt64? {
    var value: UInt64 = 0
    var size = MemoryLayout<UInt64>.size
    return sysctlbyname(name, &value, &size, nil, 0) == 0 ? value : nil
}

let memTotal = sysctlUInt64("hw.memsize") ?? 0

/// "Memory Used" as Activity Monitor counts it: app memory (internal pages
/// less purgeable ones), wired and compressed. Cached files are not "used".
func readMemoryUsed() -> UInt64? {
    var stats = vm_statistics64()
    var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.stride / MemoryLayout<integer_t>.stride)
    let result = withUnsafeMutablePointer(to: &stats) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count)
        }
    }
    guard result == KERN_SUCCESS else { return nil }
    let app = UInt64(stats.internal_page_count) &- UInt64(stats.purgeable_count)
    let pages = app + UInt64(stats.wire_count) + UInt64(stats.compressor_page_count)
    return pages * pageSize
}

func readSwap() -> (used: UInt64, total: UInt64)? {
    var usage = xsw_usage()
    var size = MemoryLayout<xsw_usage>.size
    guard sysctlbyname("vm.swapusage", &usage, &size, nil, 0) == 0 else { return nil }
    return (usage.xsu_used, usage.xsu_total)
}

// MARK: Network (64-bit counters from NET_RT_IFLIST2)

/// Interfaces that carry the Mac's own traffic: Ethernet/Wi-Fi (en*) and
/// cellular (pdp_ip*). Loopback, VPN tunnels (utun*, which would count the
/// same bytes twice), AWDL and bridges are left out.
func isCounted(_ name: String) -> Bool {
    name.hasPrefix("en") || name.hasPrefix("pdp_ip")
}

func readNetBytes() -> (rx: UInt64, tx: UInt64)? {
    var mib: [Int32] = [CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, 0]
    var length = 0
    guard sysctl(&mib, 6, nil, &length, nil, 0) == 0, length > 0 else { return nil }
    var buffer = [UInt8](repeating: 0, count: length)
    guard sysctl(&mib, 6, &buffer, &length, nil, 0) == 0 else { return nil }
    var rx: UInt64 = 0, tx: UInt64 = 0
    var offset = 0
    var nameBuffer = [CChar](repeating: 0, count: Int(IF_NAMESIZE) + 1)
    buffer.withUnsafeBytes { raw in
        while offset + MemoryLayout<if_msghdr>.size <= length {
            let header = raw.load(fromByteOffset: offset, as: if_msghdr.self)
            let messageLength = Int(header.ifm_msglen)
            if messageLength <= 0 { break }
            if Int32(header.ifm_type) == RTM_IFINFO2,
               offset + MemoryLayout<if_msghdr2>.size <= length {
                let message = raw.load(fromByteOffset: offset, as: if_msghdr2.self)
                if if_indextoname(UInt32(message.ifm_index), &nameBuffer) != nil {
                    let name = String(cString: nameBuffer)
                    if isCounted(name) {
                        rx &+= message.ifm_data.ifi_ibytes
                        tx &+= message.ifm_data.ifi_obytes
                    }
                }
            }
            offset += messageLength
        }
    }
    return (rx, tx)
}

// MARK: Disks

struct Disk { let name: String; let mount: String; let used: UInt64; let total: UInt64 }

/// The volumes a person cares about: the boot volume's data ("/", counted as
/// Finder counts the APFS container: size less what is free) and what is
/// mounted under /Volumes. Never the sealed system snapshot or the other
/// /System/Volumes/* helpers, and never a network share (it could hang).
func readDisks() -> [Disk]? {
    let count = getfsstat(nil, 0, MNT_NOWAIT)
    guard count > 0 else { return nil }
    var stats = Array(repeating: Darwin.statfs(), count: Int(count) + 4)
    let filled = stats.withUnsafeMutableBufferPointer {
        getfsstat($0.baseAddress, Int32($0.count * MemoryLayout<statfs>.stride), MNT_NOWAIT)
    }
    guard filled > 0 else { return nil }
    var disks: [Disk] = []
    for var stat in stats.prefix(Int(filled)) {
        let flags = UInt32(stat.f_flags)
        guard flags & UInt32(MNT_LOCAL) != 0 else { continue }
        let mount = withUnsafePointer(to: &stat.f_mntonname) {
            $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXPATHLEN)) { String(cString: $0) }
        }
        let kind = withUnsafePointer(to: &stat.f_fstypename) {
            $0.withMemoryRebound(to: CChar.self, capacity: Int(MFSTYPENAMELEN)) { String(cString: $0) }
        }
        if kind == "devfs" || kind == "autofs" || kind == "nullfs" { continue }
        let name: String
        if mount == "/System/Volumes/Data" {
            name = "/"
        } else if mount.hasPrefix("/Volumes/"), flags & UInt32(MNT_DONTBROWSE) == 0 {
            name = String(mount.dropFirst("/Volumes/".count))
        } else {
            continue
        }
        let blockSize = UInt64(stat.f_bsize)
        let total = UInt64(stat.f_blocks) * blockSize
        let free = UInt64(stat.f_bavail) * blockSize
        guard total > 0 else { continue }
        disks.append(Disk(name: name, mount: mount, used: total - min(free, total), total: total))
    }
    return disks.sorted { ($0.name == "/" ? 0 : 1, $0.name) < ($1.name == "/" ? 0 : 1, $1.name) }
}

let diskQueue = DispatchQueue(label: "monitor-sys.disks")

/// Reads the disks on their own queue and waits at most `timeout` seconds:
/// a stuck read leaves the rest of the reading untouched.
func readDisksBounded(timeout: Double) -> (disks: [Disk]?, error: String?) {
    let done = DispatchSemaphore(value: 0)
    var result: [Disk]? = nil
    diskQueue.async {
        result = readDisks()
        done.signal()
    }
    if done.wait(timeout: .now() + timeout) == .timedOut {
        return (nil, "disk read took over \(Int(timeout)) s")
    }
    return result == nil ? (nil, "getfsstat failed: errno \(errno)") : (result, nil)
}

// MARK: Output

func jsonString(_ text: String) -> String {
    var out = "\""
    for scalar in text.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        default:
            if scalar.value < 0x20 { out += String(format: "\\u%04x", scalar.value) } else { out.unicodeScalars.append(scalar) }
        }
    }
    return out + "\""
}

func fmt(_ value: Double) -> String { String(format: "%.1f", value) }

var lastCpu = readCpuTicks()
var lastNet = readNetBytes()
var lastNetAt = Date()
var reading = 0

while true {
    Thread.sleep(forTimeInterval: interval)
    // The parent is gone when we are reparented: stop, never linger.
    if getppid() != parentAtStart { exit(0) }

    var fields: [String] = []

    if let now = readCpuTicks(), let before = lastCpu {
        let total = now.total &- before.total
        let busy = now.busy &- before.busy
        if total > 0 && total < UInt64.max / 2 { fields.append("\"cpu\":\(fmt(100 * Double(busy) / Double(total)))") }
        lastCpu = now
    } else {
        lastCpu = readCpuTicks()
    }

    if let used = readMemoryUsed(), memTotal > 0 {
        fields.append("\"memUsed\":\(used),\"memTotal\":\(memTotal)")
    }

    if let swap = readSwap() {
        fields.append("\"swapUsed\":\(swap.used),\"swapTotal\":\(swap.total)")
    }

    let netAt = Date()
    if let now = readNetBytes() {
        if let before = lastNet {
            let seconds = max(0.001, netAt.timeIntervalSince(lastNetAt))
            // A counter that went backwards (an interface reset) reads as zero.
            let rx = now.rx >= before.rx ? Double(now.rx - before.rx) / seconds : 0
            let tx = now.tx >= before.tx ? Double(now.tx - before.tx) / seconds : 0
            fields.append("\"rx\":\(Int(rx)),\"tx\":\(Int(tx))")
        }
        lastNet = now
        lastNetAt = netAt
    }

    // Advance the counter first, so a failed disk read never repeats at once.
    let isDiskReading = reading % diskEvery == 0
    reading += 1
    if isDiskReading {
        let (disks, error) = readDisksBounded(timeout: 2)
        if let disks {
            let list = disks.map {
                "{\"name\":\(jsonString($0.name)),\"mount\":\(jsonString($0.mount)),\"used\":\($0.used),\"total\":\($0.total)}"
            }
            fields.append("\"disks\":[\(list.joined(separator: ","))]")
        }
        if let error { fields.append("\"diskError\":\(jsonString(error))") }
    }

    let line = "{" + fields.joined(separator: ",") + "}\n"
    if fputs(line, stdout) < 0 || fflush(stdout) != 0 { exit(0) }
}

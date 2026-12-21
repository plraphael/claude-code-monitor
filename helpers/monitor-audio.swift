// monitor-audio: listens to what this Mac plays (a Core Audio process tap on
// the whole system's output, macOS 14.2 or later) and prints one line per
// frame of 16 digits from 0 to 8, one per band, lows on the left; all zeros
// means silence. For the "monitor" mod.
//
// The bands are spaced logarithmically from 50 Hz to 12 kHz, read from a
// 4096-sample Hann window, with a boost that grows with frequency (+3 dB per
// octave), an automatic gain that follows the recent peak (decaying 0.99 per
// frame, with a floor so silence never divides by zero), heights in decibels
// (30 dB below the peak is an empty bar), an immediate rise and a fall of
// 0.8 per frame. About 30 frames a second while sound plays. The tap starts
// by itself when something plays and stops when nothing does: then the bars
// fall to a line of zeros, and nothing more is printed until sound returns.
//
// The tap needs the terminal app to hold the "System Audio Recording"
// permission (System Settings > Privacy & Security > Screen & System Audio
// Recording). Without it macOS hands the tap silence; after 20 s of digital
// silence the helper says so once on stderr, and keeps listening.
//
// It exits by itself when its parent goes away, when stdout closes, or, run
// with --stdin-lifeline, when its standard input closes; it takes its tap and
// private aggregate device down on the way out.

import Accelerate
import AudioToolbox
import CoreAudio
import Darwin
import Dispatch
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)
signal(SIGPIPE, SIG_IGN)

let parentAtStart = getppid()

func say(_ text: String) { fputs("monitor-audio: \(text)\n", stderr) }

// MARK: Core Audio helpers

func property<T: BitwiseCopyable>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T) -> (OSStatus, T) {
    var address = AudioObjectPropertyAddress(
        mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var value = initial
    var size = UInt32(MemoryLayout<T>.size)
    let status = AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
    return (status, value)
}

func defaultOutputUID() -> String? {
    let (status, device) = property(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, AudioDeviceID(0))
    guard status == noErr, device != kAudioObjectUnknown else { return nil }
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyDeviceUID, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var uid: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &uid) == noErr, let uid else { return nil }
    return uid.takeRetainedValue() as String
}

func fourCC(_ status: OSStatus) -> String {
    let bytes = [24, 16, 8, 0].map { UInt8((UInt32(bitPattern: status) >> $0) & 0xff) }
    if bytes.allSatisfy({ $0 >= 32 && $0 < 127 }) { return "'" + String(decoding: bytes, as: UTF8.self) + "'" }
    return String(status)
}

// MARK: Tap and aggregate device

var tapID = AudioObjectID(kAudioObjectUnknown)
var aggregateID = AudioObjectID(kAudioObjectUnknown)
var procID: AudioDeviceIOProcID?

func tearDown() {
    if aggregateID != kAudioObjectUnknown {
        if let procID {
            AudioDeviceStop(aggregateID, procID)
            AudioDeviceDestroyIOProcID(aggregateID, procID)
        }
        AudioHardwareDestroyAggregateDevice(aggregateID)
        aggregateID = AudioObjectID(kAudioObjectUnknown)
    }
    if tapID != kAudioObjectUnknown {
        AudioHardwareDestroyProcessTap(tapID)
        tapID = AudioObjectID(kAudioObjectUnknown)
    }
}

func quit(_ code: Int32, _ reason: String? = nil) -> Never {
    if let reason { say(reason) }
    tearDown()
    exit(code)
}

guard #available(macOS 14.2, *) else { quit(3, "needs macOS 14.2 or later for a process tap") }

let tap = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
tap.uuid = UUID()
tap.name = "monitor-audio"
tap.isPrivate = true
tap.muteBehavior = .unmuted

var status = AudioHardwareCreateProcessTap(tap, &tapID)
guard status == noErr else { quit(4, "could not create the system audio tap (OSStatus \(fourCC(status))); is System Audio Recording allowed for this terminal?") }

let (formatStatus, format) = property(tapID, kAudioTapPropertyFormat, AudioStreamBasicDescription())
guard formatStatus == noErr, format.mSampleRate > 0 else { quit(5, "could not read the tap's format (OSStatus \(fourCC(formatStatus)))") }
let isFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0 && format.mBitsPerChannel == 32
guard isFloat else { quit(5, "unexpected tap format: \(format.mBitsPerChannel)-bit, flags \(format.mFormatFlags)") }
let isInterleaved = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
let sampleRate = format.mSampleRate

guard let outputUID = defaultOutputUID() else { quit(6, "no default output device") }

let aggregate: [String: Any] = [
    kAudioAggregateDeviceNameKey: "monitor-audio",
    kAudioAggregateDeviceUIDKey: "monitor-audio-" + UUID().uuidString,
    kAudioAggregateDeviceMainSubDeviceKey: outputUID,
    kAudioAggregateDeviceIsPrivateKey: true,
    kAudioAggregateDeviceIsStackedKey: false,
    kAudioAggregateDeviceTapAutoStartKey: true,
    kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
    kAudioAggregateDeviceTapListKey: [[
        kAudioSubTapDriftCompensationKey: true,
        kAudioSubTapUIDKey: tap.uuid.uuidString,
    ]],
]
status = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &aggregateID)
guard status == noErr else { quit(7, "could not create the aggregate device (OSStatus \(fourCC(status)))") }

// MARK: Analysis

let size = 4096
let log2n = vDSP_Length(12)
let bandCount = 16
let lowHz = 50.0, highHz = 12_000.0
let floorAmplitude: Float = 0.0005 // about -66 dBFS: the gain never goes past this
let rangeDb: Float = 30
let hop = max(256, Int(sampleRate / 30))

guard let fft = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2)) else { quit(8, "vDSP setup failed") }
var window = [Float](repeating: 0, count: size)
vDSP_hann_window(&window, vDSP_Length(size), Int32(vDSP_HANN_DENORM))

// Bin ranges and boosts for each band.
let binHz = sampleRate / Double(size)
var bandBins: [(Int, Int)] = []
var bandBoost: [Float] = []
for band in 0..<bandCount {
    let lo = lowHz * pow(highHz / lowHz, Double(band) / Double(bandCount))
    let hi = lowHz * pow(highHz / lowHz, Double(band + 1) / Double(bandCount))
    let first = max(1, Int((lo / binHz).rounded(.down)))
    let last = max(first + 1, Int((hi / binHz).rounded(.up)))
    bandBins.append((first, min(last, size / 2)))
    bandBoost.append(Float(sqrt(sqrt(lo * hi) / lowHz))) // +3 dB per octave
}

var ring = [Float](repeating: 0, count: size)
var ringAt = 0
var sinceFrame = 0
var hopEnergy: Float = 0
var peak = floorAmplitude
var shown = [Float](repeating: 0, count: bandCount)
var lastLine = ""
var lastPrintAt = DispatchTime.now()
var lastFrameAt = DispatchTime.now()
var silentFrames = 0
var hasHeardSound = false
var hasWarnedSilence = false
let analysis = DispatchQueue(label: "monitor-audio.analysis")

var real = [Float](repeating: 0, count: size / 2)
var imag = [Float](repeating: 0, count: size / 2)
var windowed = [Float](repeating: 0, count: size)
var power = [Float](repeating: 0, count: size / 2)

func emit(_ line: String) {
    let now = DispatchTime.now()
    let isSilentRepeat = line == lastLine && line.allSatisfy { $0 == "0" }
    if isSilentRepeat && now.uptimeNanoseconds - lastPrintAt.uptimeNanoseconds < 1_000_000_000 { return }
    lastLine = line
    lastPrintAt = now
    // stdout closed: leave at once. Stopping the device from inside its own
    // I/O block could wait on itself; the tap and the private aggregate
    // device go with the process anyway.
    if fputs(line + "\n", stdout) < 0 || fflush(stdout) != 0 { exit(0) }
}

func analyse(isSilent: Bool) {
    var levels = [Float](repeating: 0, count: bandCount)
    if !isSilent {
        // Unroll the ring so the oldest sample comes first, then window it.
        for index in 0..<size { windowed[index] = ring[(ringAt + index) % size] * window[index] }
        real.withUnsafeMutableBufferPointer { realPointer in
            imag.withUnsafeMutableBufferPointer { imagPointer in
                var split = DSPSplitComplex(realp: realPointer.baseAddress!, imagp: imagPointer.baseAddress!)
                windowed.withUnsafeBufferPointer { samples in
                    samples.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: size / 2) {
                        vDSP_ctoz($0, 2, &split, 1, vDSP_Length(size / 2))
                    }
                }
                vDSP_fft_zrip(fft, &split, 1, log2n, FFTDirection(FFT_FORWARD))
                vDSP_zvmags(&split, 1, &power, 1, vDSP_Length(size / 2))
            }
        }
        // vDSP's real FFT is twice the DFT; a full-scale sine under this window
        // then reads about 1 once divided by size / 2.
        let scale = Float(size) / 2
        var amplitudes = [Float](repeating: 0, count: bandCount)
        for band in 0..<bandCount {
            let (first, last) = bandBins[band]
            var sum: Float = 0
            for bin in first..<last { sum += power[bin] }
            amplitudes[band] = sqrt(sum / Float(last - first)) / scale * bandBoost[band]
        }
        peak = max(peak * 0.99, amplitudes.max() ?? 0, floorAmplitude)
        for band in 0..<bandCount {
            let db = 20 * log10(max(amplitudes[band], 1e-9) / peak)
            levels[band] = min(8, max(0, (db + rangeDb) / rangeDb * 8))
        }
    } else {
        peak = max(peak * 0.99, floorAmplitude)
    }
    for band in 0..<bandCount { shown[band] = max(levels[band], shown[band] * 0.8) }
    let digits = shown.map { String(min(8, max(0, Int($0.rounded())))) }
    emit(digits.joined())
}

/// Takes one buffer of float samples, mixes it to mono into the ring, and
/// analyses a frame every `hop` samples.
func take(_ samples: UnsafePointer<Float>, frames: Int, channels: Int, stride: Int) {
    for frame in 0..<frames {
        var sum: Float = 0
        for channel in 0..<channels { sum += samples[frame * stride + channel] }
        let mono = sum / Float(max(1, channels))
        ring[ringAt] = mono
        ringAt = (ringAt + 1) % size
        hopEnergy += mono * mono
        sinceFrame += 1
        if sinceFrame >= hop {
            lastFrameAt = DispatchTime.now()
            let rms = sqrt(hopEnergy / Float(sinceFrame))
            let isSilent = rms < 1e-5
            sinceFrame = 0
            hopEnergy = 0
            if isSilent { silentFrames += 1 } else { silentFrames = 0; hasHeardSound = true }
            if !hasHeardSound && !hasWarnedSilence && silentFrames > 30 * 20 {
                hasWarnedSilence = true
                say("only digital silence for 20 s: nothing is playing, or System Audio Recording is not allowed for this terminal")
            }
            analyse(isSilent: isSilent)
        }
    }
}

status = AudioDeviceCreateIOProcIDWithBlock(&procID, aggregateID, analysis) { _, input, _, _, _ in
    let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
    if isInterleaved {
        for buffer in buffers {
            guard let data = buffer.mData else { continue }
            let channels = Int(max(1, buffer.mNumberChannels))
            let frames = Int(buffer.mDataByteSize) / (4 * channels)
            take(data.assumingMemoryBound(to: Float.self), frames: frames, channels: channels, stride: channels)
        }
    } else if let first = buffers.first, let data = first.mData {
        // Non-interleaved: the first channel stands for the mix.
        take(data.assumingMemoryBound(to: Float.self), frames: Int(first.mDataByteSize) / 4, channels: 1, stride: 1)
    }
}
guard status == noErr, procID != nil else { quit(9, "could not add the I/O proc (OSStatus \(fourCC(status)))") }

status = AudioDeviceStart(aggregateID, procID)
guard status == noErr else { quit(10, "could not start the tap (OSStatus \(fourCC(status)))") }

// MARK: Lifetime

var signalSources: [DispatchSourceSignal] = []
for number in [SIGTERM, SIGINT, SIGHUP] {
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler { quit(0) }
    source.resume()
    signalSources.append(source)
}

// While the tap is stopped no buffer comes: let the bars fall to zero.
let idleWatch = DispatchSource.makeTimerSource(queue: analysis)
idleWatch.schedule(deadline: .now() + 0.1, repeating: 1.0 / 30)
idleWatch.setEventHandler {
    let isIdle = DispatchTime.now().uptimeNanoseconds - lastFrameAt.uptimeNanoseconds > 200_000_000
    if isIdle && shown.contains(where: { $0 >= 0.5 }) { analyse(isSilent: true) }
}
idleWatch.resume()

if CommandLine.arguments.contains("--stdin-lifeline") {
    // The mod keeps our stdin open; end of file means it let go of us.
    Thread.detachNewThread {
        var byte: UInt8 = 0
        while read(STDIN_FILENO, &byte, 1) > 0 {}
        DispatchQueue.main.async { quit(0) }
    }
}

let parentWatch = DispatchSource.makeTimerSource(queue: .main)
parentWatch.schedule(deadline: .now() + 1, repeating: 1)
parentWatch.setEventHandler { if getppid() != parentAtStart { quit(0) } }
parentWatch.resume()

dispatchMain()

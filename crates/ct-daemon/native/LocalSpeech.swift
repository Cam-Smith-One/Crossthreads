// Standalone helper. SpeechTranscriber uses an installed on-device model.
import AVFoundation
import Foundation
import Speech

@main struct LocalSpeech {
    static func main() async {
        guard SpeechTranscriber.isAvailable else { exit(3) }
        let locales = await SpeechTranscriber.installedLocales
        let preferred = Locale.preferredLanguages.map { Locale(identifier: $0) } + [Locale(identifier: "en_US")]
        let locale = preferred.compactMap { requested in
            locales.first { $0.identifier.replacingOccurrences(of: "_", with: "-").lowercased()
                == requested.identifier.replacingOccurrences(of: "_", with: "-").lowercased() }
            ?? locales.first { $0.language.languageCode == requested.language.languageCode }
        }.first ?? locales.first
        guard let locale else { exit(3) }
        if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "--status" {
            print("available")
            return
        }
        guard CommandLine.arguments.count == 2 else { exit(2) }
        do {
            if CommandLine.arguments[1] == "--stream" {
                try await stream(locale: locale)
                return
            }
            let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
            let transcript = Task {
                var parts: [String] = []
                for try await result in transcriber.results where result.isFinal {
                    parts.append(String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines))
                }
                return parts.filter { !$0.isEmpty }.joined(separator: " ")
            }
            try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
            print(try await transcript.value)
        } catch {
            // Do not include audio, transcripts, URLs or system diagnostics in logs.
            exit(4)
        }
    }

    static func stream(locale: Locale) async throws {
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let (audio, input) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let reader = Task.detached {
            defer { input.finish() }
            guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false) else { return }
            let stdin = FileHandle.standardInput
            var pending = Data()
            while let bytes = try stdin.read(upToCount: 6400), !bytes.isEmpty {
                pending.append(bytes)
                let frames = pending.count / 2
                guard frames > 0 else { continue }
                guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
                      let samples = buffer.int16ChannelData?[0] else { return }
                buffer.frameLength = AVAudioFrameCount(frames)
                pending.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: frames * 2))
                pending.removeFirst(frames * 2)
                input.yield(AnalyzerInput(buffer: buffer))
            }
        }
        let transcript = Task {
            var finalized: [String] = []
            for try await result in transcriber.results {
                let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                if result.isFinal && !text.isEmpty { finalized.append(text) }
                let current = (result.isFinal || text.isEmpty ? finalized : finalized + [text]).joined(separator: " ")
                guard let json = try? JSONEncoder().encode(current) else { continue }
                FileHandle.standardOutput.write(json + Data([10]))
            }
        }
        try await analyzer.start(inputSequence: audio)
        try await reader.value
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        try await transcript.value
    }
}

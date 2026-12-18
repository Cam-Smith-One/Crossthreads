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
}

import Foundation
import KeyCore
import Observation

/// Plays a recorded mission back through the same reducer the live app uses.
/// Long quiet stretches (a model thinking, a person away) are shortened so a
/// replay keeps moving.
@MainActor
@Observable
final class ReplayPlayer {
    static let speeds: [Double] = [1, 2, 4, 8]
    private static let maxGap: Double = 1500

    let summary: ReplaySummary
    private(set) var state = MissionState()
    private(set) var isPlaying = false
    /// Playback position on the shortened timeline, in milliseconds.
    private(set) var clock: Double = 0
    var speed: Double = 2
    let duration: Double

    @ObservationIgnored private let frames: [ReplayFrame]
    @ObservationIgnored private let times: [Double]
    @ObservationIgnored private var applied = 0
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private let project: ProjectInfo?

    init(data: ReplayData, project: ProjectInfo?) {
        summary = data.summary
        frames = data.frames
        self.project = project
        var t: Double = 0
        var prev: Double = 0
        var out: [Double] = []
        out.reserveCapacity(frames.count)
        for f in frames {
            t += min(max(0, f.t - prev), Self.maxGap)
            prev = f.t
            out.append(t)
        }
        times = out
        duration = out.last ?? 0
        rebuild()
    }

    var progress: Double { duration > 0 ? clock / duration : 0 }
    var atEnd: Bool { applied >= frames.count }

    func play() {
        if atEnd { seek(to: 0) }
        isPlaying = true
        task?.cancel()
        task = Task { [weak self] in
            var last = Date()
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(33))
                guard let self, self.isPlaying else { return }
                let now = Date()
                self.clock = min(self.duration, self.clock + now.timeIntervalSince(last) * 1000 * self.speed)
                last = now
                self.advance()
                if self.atEnd {
                    self.isPlaying = false
                    return
                }
            }
        }
    }

    func pause() {
        isPlaying = false
        task?.cancel()
        task = nil
    }

    func toggle() { isPlaying ? pause() : play() }

    /// Jump to a point (0…duration). Going back replays from the start, which is fast.
    func seek(to t: Double) {
        let target = min(max(0, t), duration)
        if target < clock { rebuild() }
        clock = target
        advance()
    }

    private func rebuild() {
        state = MissionState()
        if let p = project {
            state.projectId = p.id
            state.setProject(name: p.name, path: p.cwd)
        }
        applied = 0
        clock = 0
    }

    private func advance() {
        let base = summary.startedAt / 1000
        while applied < frames.count, times[applied] <= clock {
            let f = frames[applied]
            state.apply(f.e, now: Date(timeIntervalSince1970: base + f.t / 1000))
            applied += 1
        }
    }
}

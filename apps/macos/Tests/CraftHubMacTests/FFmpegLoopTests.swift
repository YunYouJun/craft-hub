import Foundation
import Testing

@testable import CraftHubMac

struct FFmpegLoopTests {
  @Test func isolatesInputAndOutputOptions() {
    let inputs = [
      "-loop", "1", "-i", "frame name.png", "-i", "video.mp4", "-loop", "1", "-i", "mask.png", "-filter_complex",
      "[1][2]alphamerge[fg];[0][fg]overlay=shortest=1[out]", "-map", "[out]",
    ]
    #expect(FFmpegLoopCheck.analyze(inputs + ["-shortest", "out.mp4"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(inputs + ["-t", "44.0", "out.mp4"]) == .bounded)
    #expect(FFmpegLoopCheck.analyze(inputs + ["-t", "44", "a.mp4", "b.mp4"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(inputs + ["-t", "0", "out.mp4"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(["-loop", "1", "-t", "1", "-i", "image.png", "out.mp4"]) == .review)
    #expect(FFmpegLoopCheck.analyze(["-stream_loop", "-1", "-i", "in", "-to", "00:00:02", "out"]) == .bounded)
    #expect(FFmpegLoopCheck.analyze(["-stream_loop", "3", "-i", "in", "out"]) == .noLoop)
    #expect(FFmpegLoopCheck.analyze(["-loop", "1", "-i", "in", "-frames:v", "30", "out"]) == .bounded)
    #expect(FFmpegLoopCheck.analyze(["-i", "in", "-loop", "0", "out.gif"]) == .noLoop)
    #expect(FFmpegLoopCheck.analyze(["-i", "in", "-metadata", "comment=-loop 1", "out"]) == .noLoop)
  }

  @Test func recognizesFilterLoops() {
    #expect(FFmpegLoopCheck.analyze(["-f", "lavfi", "-i", "testsrc,loop=-1:size=2", "out"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(["-i", "in", "-af", "aloop=loop=-1:size=200", "-frames:v", "3", "out"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(["-i", "in", "-vf", "loop=loop=-1:size=30", "out"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(["-i", "in", "-filter_complex", "[0:a]aloop=-1:size=1024[a]", "out"]) == .risk)
    #expect(FFmpegLoopCheck.analyze(["-i", "in", "-vf", "loop=3:5", "out"]) == .noLoop)
  }

  @Test func readsOnlyArgc() {
    let raw: [UInt8] = [3, 0, 0, 0] + Array("/bin/ffmpeg\0\0ffmpeg\0-i\0name with spaces\0ENV=test\0".utf8)
    #expect(FFmpegLoopCheck.argv(raw[...]) == ["-i", "name with spaces"])
    #expect(FFmpegLoopCheck.argv(raw.prefix(19)) == nil)
  }
}

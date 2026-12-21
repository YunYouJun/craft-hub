import AppKit

/// Decode bounded, provider-supplied image data locally, with the same formats accepted by the web icon view.
@MainActor enum InlineIconArtwork {
  private static var cache: [String: NSImage] = [:]

  static func image(_ value: String?) -> NSImage? {
    guard let value, value.utf8.count <= 512 * 1024 else { return nil }
    if let cached = cache[value] { return cached }
    guard let separator = value.firstIndex(of: ",") else { return nil }
    let types = ["png", "jpeg", "gif", "webp", "avif", "svg+xml"]
    guard types.contains(where: { value[..<separator] == "data:image/\($0);base64" }),
      let data = Data(base64Encoded: String(value[value.index(after: separator)...])),
      let image = NSImage(data: data), image.isValid
    else { return nil }
    if cache.count >= 128 { cache.removeAll(keepingCapacity: true) }
    cache[value] = image
    return image
  }
}

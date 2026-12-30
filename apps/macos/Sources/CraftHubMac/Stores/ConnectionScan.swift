import AppKit
import CraftHubMacCore
import ImageIO

/// A short-lived, confirmed login image. Never part of a persisted Home snapshot.
struct ConnectionScan: Identifiable {
  let id: String
  let expiresAt: Date
  let image: NSImage

  init?(_ connection: IntegrationPresentation.Connection, now: Date) {
    let prefix = "data:image/png;base64,"
    guard !connection.connected, connection.authorizationUrl == nil, connection.deviceAuthorization == nil,
      let form = Self.scanForm(connection), let deadline = form.challengeExpiresAt,
      let expiry = (try? Date(deadline, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        ?? (try? Date(deadline, strategy: .iso8601)), expiry > now, expiry.timeIntervalSince(now) <= 600,
      let encoded = form.challengeImage, encoded.utf8.count <= 128_000, encoded.hasPrefix(prefix),
      let bytes = Data(base64Encoded: String(encoded.dropFirst(prefix.count))),
      let source = CGImageSourceCreateWithData(bytes as CFData, nil),
      CGImageSourceGetType(source) as String? == "public.png", CGImageSourceGetCount(source) == 1,
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int, width == height, (1...2048).contains(width),
      let raster = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { return nil }
    id = deadline
    expiresAt = expiry
    image = NSImage(cgImage: raster, size: .zero)
  }

  func isPending(in connection: IntegrationPresentation.Connection) -> Bool {
    Self.scanForm(connection)?.challengeExpiresAt == id
  }

  private static func scanForm(_ connection: IntegrationPresentation.Connection) -> IntegrationPresentation.Connection
    .Form?
  {
    let forms = connection.forms?.filter { $0.id == "qr-code" }
    guard forms?.count == 1, let form = forms?.first, form.fields.isEmpty, form.browserAuthorization == nil
    else { return nil }
    return form
  }
}

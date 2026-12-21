import Foundation

public struct DocumentSpace: Decodable, Identifiable, Sendable {
  public struct Preferences: Codable, Sendable {
    public let projectId: String?
    public let editor: String

    public init(projectId: String?, editor: String) {
      self.projectId = projectId
      self.editor = editor
    }
  }

  public let id: String
  public let title: String
  public let kind: String
  public let rootPath: String?
  public let preferences: Preferences?

  public var localRoot: String? {
    guard kind == "local", let rootPath, rootPath.hasPrefix("/") else { return nil }
    return rootPath
  }

  public var vaultURL: URL? {
    guard let localRoot,
      let path = localRoot.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
    else { return nil }
    return URL(string: "obsidian://open?path=\(path)")
  }

  /// Never silently substitute a posts subdirectory when a linked site was removed.
  public func siteRoot(in projects: [PaletteProject]) -> String? {
    guard let localRoot else { return nil }
    guard let id = preferences?.projectId else { return localRoot }
    return projects.first { $0.id == id }?.path
  }
}

extension RuntimeAPIClient {
  public func documentSpaces() async throws -> [DocumentSpace] {
    try await fetch(path: "/api/document-spaces")
  }

  public func registerSpace(path: String, preferences: DocumentSpace.Preferences?) async throws -> DocumentSpace {
    struct Registration: Encodable {
      let path: String
      let preferences: DocumentSpace.Preferences?
    }
    let body = try JSONEncoder().encode(Registration(path: path, preferences: preferences))
    return try await fetch(path: "/api/document-spaces/local", body: body)
  }
}

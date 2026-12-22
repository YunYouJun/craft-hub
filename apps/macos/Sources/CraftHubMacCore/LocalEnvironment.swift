import Foundation

/// Read-only observations from the connected runtime. No executable is launched by the UI.
public struct LocalEnvironmentSnapshot: Decodable, Sendable {
  public struct Tool: Decodable, Identifiable, Sendable {
    public enum Status: String, Decodable, Sendable { case available, missing, unsupported, error }
    public let id: String
    public let name: String
    public let status: Status
    public let version: String?
    public let executablePath: String?
    public let resolvedPath: String?
    public let source: String?
    public let reason: String?
    public let message: String?
  }
  public struct Runtime: Decodable, Sendable {
    public let version: String
    public let arch: String
    public let executablePath: String
  }
  public let schemaVersion: Int
  public let checkedAt: String
  public let runtime: Runtime
  public let searchDirectories: [String]
  public let tools: [Tool]
}

extension RuntimeAPIClient {
  /// Inspect the runtime's fixed tool list without accepting paths or commands.
  public func localEnvironment() async throws -> LocalEnvironmentSnapshot {
    let result: LocalEnvironmentSnapshot = try await fetch(path: "/api/environment")
    guard result.schemaVersion == 1 else { throw RuntimeAPIError.incompatibleVersion }
    return result
  }
}

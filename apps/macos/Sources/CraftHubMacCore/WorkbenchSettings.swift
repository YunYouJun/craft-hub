import Foundation

/// Only values editable by the native project and shortcut panes cross this boundary.
public struct WorkbenchSettings: Codable, Equatable, Sendable {
  public struct Editor: Codable, Equatable, Sendable {
    public struct Custom: Codable, Equatable, Sendable {
      public var name = ""
      public var command = ""
      public var args = ["{path}"]
      public init() {}
    }
    public var `default` = "vscode"
    public var custom: Custom?
    public init() {}
  }
  public struct Codex: Codable, Equatable, Sendable {
    public var model: String?
    public var reasoningEffort: String?
    public init() {}
  }
  public var editor: Editor
  public var codex: Codex
  public var repositoriesRoot: String
  public var shortcuts: [String: String]
  enum CodingKeys: String, CodingKey {
    case editor = "workbench.editor"
    case codex = "workbench.codex"
    case repositoriesRoot = "workbench.repositoriesRoot"
    case shortcuts = "workbench.shortcuts"
  }

  public struct Snapshot: Decodable, Sendable {
    public let settings: WorkbenchSettings
    public let revision: String
  }
}

/// The runtime only exposes the public MCP launch configuration and granted read scopes.
public struct AgentConnectionStatus: Decodable, Sendable {
  public struct Configuration: Codable, Sendable {
    public struct Server: Codable, Sendable {
      public let command: String
      public let args: [String]
    }
    public let mcpServers: [String: Server]
  }
  public let available: Bool
  public let enabled: Bool
  public let projectIds: [String]
  public let integrationRead: Bool
  public let lastConnectedAt: String?
  public let mcpConfig: Configuration?
  public let checkCommand: [String]?
}

extension RuntimeAPIClient {
  public func workbenchSettings() async throws -> WorkbenchSettings.Snapshot {
    try await fetch(path: "/api/settings")
  }

  /// Patch only edited keys. Never retry a write against a newer revision.
  public func saveWorkbenchSettings(_ draft: WorkbenchSettings, from base: WorkbenchSettings.Snapshot)
    async throws -> WorkbenchSettings.Snapshot
  {
    struct Patch: Encodable {
      let revision: String
      let settings: Changes
    }
    struct Changes: Encodable {
      typealias CodingKeys = WorkbenchSettings.CodingKeys
      let editor: WorkbenchSettings.Editor?
      let codex: WorkbenchSettings.Codex?
      let repositoriesRoot: String?
      let shortcuts: [String: String]?
    }
    let original = base.settings
    guard draft != original else { return base }
    let changes = Changes(
      editor: draft.editor != original.editor ? draft.editor : nil,
      codex: draft.codex != original.codex ? draft.codex : nil,
      repositoriesRoot: draft.repositoriesRoot != original.repositoriesRoot ? draft.repositoriesRoot : nil,
      shortcuts: draft.shortcuts != original.shortcuts ? draft.shortcuts : nil)
    let body = try JSONEncoder().encode(Patch(revision: base.revision, settings: changes))
    return try await fetch(path: "/api/settings", body: body, method: "PATCH")
  }

  public func agentConnection() async throws -> AgentConnectionStatus {
    try await fetch(path: "/api/agent-connection")
  }

  public func setAgentConnection(enabled: Bool, projects: Set<String>, integrations: Bool) async throws
    -> AgentConnectionStatus
  {
    let body = try JSONSerialization.data(withJSONObject: [
      "enabled": enabled, "projectIds": enabled ? projects.sorted() : [], "integrationRead": enabled && integrations,
    ])
    return try await fetch(path: "/api/agent-connection", body: body)
  }
}

import Foundation

/// A projection of the runtime's progress snapshot. Never match titles or working directories.
public struct WorkSessions: Decodable, Equatable, Sendable {
  public struct Session: Decodable, Equatable, Sendable {
    public let harness: String
    public let id: String
    public let title: String
    public let state: String
    public let canOpenSession: Bool
    public let updatedAt: String?
    public var destination: Destination { Destination(target: harness, sessionId: id) }
  }
  public struct Destination: Codable, Equatable, Hashable, Sendable {
    public let target: String
    public let sessionId: String
  }
  private struct Link: Decodable {
    struct Item: Decodable { let sourceKey: String }
    let workItem: Item
    let target: String
    let sessionId: String
  }
  public private(set) var sessions: [Session]
  public let links: [[String]: Destination]
  private enum CodingKeys: CodingKey { case sessions, links }
  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    sessions = try values.decode([Session].self, forKey: .sessions)
    var index = [[String]: Destination]()
    for link in try values.decodeIfPresent([Link].self, forKey: .links) ?? [] {
      if let parts = try? JSONDecoder().decode([String].self, from: Data(link.workItem.sourceKey.utf8)),
        parts.count == 6
      {
        index[parts] = Destination(target: link.target, sessionId: link.sessionId)
      }
    }
    links = index
  }
  public func withoutLiveSessions() -> WorkSessions {
    var cached = self
    cached.sessions = []
    return cached
  }
  public func linked(to source: WorkItemSourceReference) -> Destination? {
    links[[source.providerId, source.instanceId, source.accountId, source.containerId, source.kind, source.itemId]]
  }
}

extension RuntimeAPIClient {
  public func workSessions() async throws -> WorkSessions {
    try await fetch(path: "/api/agent-progress")
  }
  public func changeWorkSession(source: WorkItemSourceReference, title: String, session: WorkSessions.Destination?)
    async throws
  {
    struct Request: Encodable {
      let sourceRef: WorkItemSourceReference
      let title: String
      let session: WorkSessions.Destination?
      enum CodingKeys: CodingKey { case sourceRef, title, session }
      func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(sourceRef, forKey: .sourceRef)
        try container.encode(title, forKey: .title)
        try container.encode(session, forKey: .session)
      }
    }
    struct Reply: Decodable { let ok: Bool }
    let body = try JSONEncoder().encode(Request(sourceRef: source, title: String(title.prefix(140)), session: session))
    let reply: Reply = try await fetch(path: "/api/agent-progress/links", body: body)
    guard reply.ok else { throw RuntimeAPIError.invalidResponse }
  }
  public func openWorkSession(_ destination: WorkSessions.Destination) async throws -> Bool {
    struct Reply: Decodable {
      let mode: String
      let sessionId: String?
    }
    let reply: Reply = try await fetch(path: "/api/agent-progress/open", body: JSONEncoder().encode(destination))
    return reply.mode == "session" && reply.sessionId == destination.sessionId
  }
}

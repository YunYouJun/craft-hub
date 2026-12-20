import Foundation

/// Local references reported by Workstation. No remote fetch is performed during discovery.
public struct LocalRepository: Decodable, Identifiable, Sendable {
  public let path: String
  public let branch: String?
  public let upstream: String?
  public let host: String?
  public let states: [String]?
  public var canFastForwardBehind: Bool {
    states == ["behind"] && branch?.isEmpty == false && upstream?.isEmpty == false
  }
  public let details: String
  public struct State: Decodable, Sendable {
    public let staged, unstaged, untracked, stashes, ahead, behind: Int
    public let detached, hasHead, upstreamGone, failed: Bool
  }
  public let state: State?
  public var id: String { path }
}

extension RuntimeAPIClient {
  public func installWorkstationLauncher() async throws {
    struct Result: Decodable { let status: String }
    let result: Result = try await fetch(
      path: "/api/native-host/repositories", body: Data(#"{"action":"install","confirmed":true}"#.utf8))
    guard result.status == "installed" else { throw RuntimeAPIError.invalidResponse }
  }

  public func repositories(root: String) async throws -> [LocalRepository] {
    struct Report: Decodable { let repositories: [LocalRepository] }
    let report: Report = try await fetch(
      path: "/api/native-host/repositories",
      body: JSONEncoder().encode(["action": "scan", "root": root]), timeout: 195)
    return report.repositories
  }

  public func trustRepository(projectID: String) async throws -> PaletteProject {
    try await fetch(path: "/api/projects/\(Self.segment(projectID))/trust", body: Data("{}".utf8))
  }

  public func pullRepository(_ repository: LocalRepository, projectID: String, behindOnly: Bool = false) async throws
    -> String
  {
    struct Result: Decodable { let status: String }
    struct Request: Encodable {
      let action = "pull"
      let confirmed = true
      let behindOnly: Bool
      let projectId: String
      let path: String
      let branch: String
      let upstream: String
    }
    guard let branch = repository.branch, let upstream = repository.upstream else {
      throw RuntimeAPIError.invalidResponse
    }
    let request = Request(
      behindOnly: behindOnly, projectId: projectID, path: repository.path, branch: branch, upstream: upstream)
    let result: Result = try await fetch(
      path: "/api/native-host/repositories", body: JSONEncoder().encode(request), timeout: 375)
    return result.status
  }
}

public struct RepositoryCleanup: Decodable, Identifiable, Sendable {
  public let path: String
  public let head: String
  public let upstream: String
  public let ignored, historyObjects, localCommits: Int
  public let blockers: [String]
  public let review: String?
  public let moved: Bool
  public var id: String { path }
  public var needsAcknowledgment: Bool { ignored > 0 || historyObjects > 0 }
}

extension RuntimeAPIClient {
  public func repositoryCleanup(root: String, path: String, review: String? = nil, acceptLocalData: Bool = false)
    async throws -> RepositoryCleanup
  {
    struct Request: Encodable {
      let root, path: String
      let review: String?
      let confirmed, acceptLocalData: Bool
      let action: String
    }
    let request = Request(
      root: root, path: path, review: review, confirmed: review != nil, acceptLocalData: acceptLocalData,
      action: review == nil ? "cleanup-preview" : "cleanup-trash")
    let response: RepositoryCleanup = try await fetch(
      path: "/api/native-host/repositories", body: JSONEncoder().encode(request), timeout: 195)
    guard response.path == path, response.moved == (review != nil) else { throw RuntimeAPIError.invalidResponse }
    return response
  }
}

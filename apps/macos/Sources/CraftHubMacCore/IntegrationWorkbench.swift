import Foundation

/// Inert declaration inputs. Native clients never turn these values into executable code.
public indirect enum IntegrationValue: Codable, Sendable, Equatable {
  case string(String)
  case number(Double)
  case bool(Bool)
  case null
  case object([String: IntegrationValue])
  case array([IntegrationValue])
  public init(from decoder: Decoder) throws {
    let value = try decoder.singleValueContainer()
    if value.decodeNil() {
      self = .null
    } else if let bool = try? value.decode(Bool.self) {
      self = .bool(bool)
    } else if let number = try? value.decode(Double.self) {
      self = .number(number)
    } else if let object = try? value.decode([String: IntegrationValue].self) {
      self = .object(object)
    } else if let array = try? value.decode([IntegrationValue].self) {
      self = .array(array)
    } else {
      self = .string(try value.decode(String.self))
    }
  }
  public func encode(to encoder: Encoder) throws {
    var value = encoder.singleValueContainer()
    switch self {
    case .string(let text): try value.encode(text)
    case .number(let number): try value.encode(number)
    case .bool(let flag): try value.encode(flag)
    case .null: try value.encodeNil()
    case .object(let object): try value.encode(object)
    case .array(let array): try value.encode(array)
    }
  }
}

/// Optional, versioned runtime presentation of existing integration action results.
public struct IntegrationPresentation: Decodable, Sendable {
  public let version: Int
  public let kind: String
  public let connection: Connection?
  public let page: Page?
  public let entity: Entity?
  public let resources: IntegrationResourcePage?
  public var entityPage: Page? {
    if let page { return page }
    guard let entity else { return nil }
    return Page(items: [entity], nextCursor: nil, coverage: nil, fetchedAt: nil, cache: nil, currentUser: nil)
  }
  public struct Connection: Decodable, Sendable {
    public let connected: Bool
    public let accountLabel: String?
    public let message: String?
    public let session: Session?
    public let reviewRevision: String?
    public let forms: [Form]?
    public let links: [Link]?
    public let authorizationUrl: String?
    public let deviceAuthorization: DeviceAuthorization?
    public let capabilities: Capabilities?
    public struct Capabilities: Decodable, Sendable { public let create: Bool? }
    public struct Link: Decodable, Sendable {
      public let title: String
      public let url: String
    }
    public struct DeviceAuthorization: Decodable, Sendable {
      public let verificationUrl: String
      public let userCode: String
      public let expiresAt: String
    }
    public struct Form: Decodable, Identifiable, Sendable {
      public let id: String
      public let title: String
      public let description: String?
      public let submitLabel: String
      public let browserAuthorization: ConnectionBrowserAuthorization?
      public let challengeImage: String?
      public let challengeExpiresAt: String?
      public let fields: [Field]
      public struct Field: Decodable, Identifiable, Sendable {
        public let id: String
        public let label: String
        public let type: String
        public let required: Bool?
        public let value: String?
        public let placeholder: String?
      }
    }
    public struct Session: Decodable, Sendable {
      public let cacheKey: String?
      public let cacheReads: Bool?
      public let expiresAt: String?
      public let renewal: String?
    }
  }
  public struct Page: Decodable, Sendable {
    public var items: [Entity]
    public var nextCursor: String?
    public var coverage: String?
    public let fetchedAt: String?
    public let cache: Cache?
    public let currentUser: User?
    public struct Cache: Decodable, Sendable {
      public let reason: String
      public let readOnly: Bool
    }
    public struct User: Decodable, Sendable { public let id: String }
  }
  public struct Entity: Codable, Identifiable, Sendable, Equatable {
    public let key: String
    public let id: String
    public let title: String
    public let active: Bool
    public let personal: Bool
    public let url: String?
    public let description: String?
    public let status: String?
    public let statusLabel: String?
    public let statusCategory: String?
    public let statusUpdateAvailable: Bool?
    public let archived: Bool?
    public let sourceRef: WorkItemSourceReference?
    public let metadata: [String: IntegrationValue]?
    public let details: [Detail]?
    public let configurationToggle: ConfigurationToggle?
    public struct Detail: Codable, Sendable, Equatable {
      public let label: String
      public let value: String
    }
    public struct ConfigurationToggle: Codable, Sendable, Equatable {
      public let enabled: Bool
      public let inherited: Bool
      public let revision: String
      public let scope: String
    }

    /// Build action targets from already loaded presentations, preserving the complete native identity.
    public init(
      key: String, id: String, title: String, active: Bool, personal: Bool, url: String? = nil,
      description: String? = nil, status: String? = nil, statusLabel: String? = nil,
      statusCategory: String? = nil, statusUpdateAvailable: Bool? = nil, archived: Bool? = nil,
      sourceRef: WorkItemSourceReference? = nil, metadata: [String: IntegrationValue]? = nil,
      details: [Detail]? = nil, configurationToggle: ConfigurationToggle? = nil
    ) {
      self.key = key
      self.id = id
      self.title = title
      self.active = active
      self.personal = personal
      self.url = url
      self.description = description
      self.status = status
      self.statusLabel = statusLabel
      self.statusCategory = statusCategory
      self.statusUpdateAvailable = statusUpdateAvailable
      self.archived = archived
      self.sourceRef = sourceRef
      self.metadata = metadata
      self.details = details
      self.configurationToggle = configurationToggle
    }

    /// Provider write receipts may omit source and display fields; retain them only for the same exact item.
    public func merging(_ next: Self) -> Self {
      Self(
        key: key, id: id, title: next.title, active: next.active, personal: personal,
        url: next.url ?? url, description: next.description ?? description, status: next.status ?? status,
        statusLabel: next.statusLabel ?? (next.status == nil || next.status == status ? statusLabel : nil),
        statusCategory: next.statusCategory ?? (next.status == nil || next.status == status ? statusCategory : nil),
        statusUpdateAvailable: next.statusUpdateAvailable ?? statusUpdateAvailable, archived: next.archived ?? archived,
        sourceRef: next.sourceRef ?? sourceRef,
        metadata: metadata.map { $0.merging(next.metadata ?? [:]) { _, next in next } } ?? next.metadata,
        details: next.details ?? details, configurationToggle: next.configurationToggle ?? configurationToggle)
    }
  }
}

extension RuntimeAPIClient {
  /// Keep the runtime's project resolution, confirmation and trust checks on every read/write.
  public func integrationPresentation(
    integration: String, action: String, project: String? = nil,
    input: [String: IntegrationValue] = [:], confirmed: Bool = false, reviewedAction: [String: String]? = nil,
    reviewedConnection: String? = nil
  ) async throws -> IntegrationPresentation {
    struct Body: Encodable {
      let input: [String: IntegrationValue]
      let confirmed: Bool
      let reviewedAction: [String: String]?
      let reviewedConnection: String?
    }
    let prefix = try project.map { "/api/projects/\(try Self.segment($0))" } ?? "/api"
    let result: IntegrationPresentation = try await fetch(
      path: "\(prefix)/integrations/\(try Self.segment(integration))/actions/\(try Self.segment(action))",
      body: JSONEncoder().encode(
        Body(input: input, confirmed: confirmed, reviewedAction: reviewedAction, reviewedConnection: reviewedConnection)
      ),
      query: [.init(name: "presentation", value: "workbench-v1")])
    guard result.version == 1 else { throw RuntimeAPIError.incompatibleVersion }
    return result
  }
}

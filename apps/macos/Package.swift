// swift-tools-version: 6.0
import PackageDescription

// Prototype of the native macOS host from ADR 0012. The app owns the window chrome and runs the shared
// TypeScript runtime as a sidecar on the user's own Node.
let package = Package(
  name: "CraftHubMac",
  platforms: [.macOS(.v15)],
  products: [
    .executable(name: "CraftHubMac", targets: ["CraftHubMac"])
  ],
  dependencies: [
    .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.10.0"),
    .package(url: "https://github.com/migueldeicaza/SwiftTerm", exact: "1.19.0"),
    .package(url: "https://github.com/YunLeFun/ylf.git", revision: "933d3e0ac7953fa5a70c75cdb8914cba7f5bbe27"),
  ],
  targets: [
    .target(name: "CraftHubMacCore", swiftSettings: [.swiftLanguageMode(.v5)]),
    .target(
      name: "YunleAccountHost",
      dependencies: [
        "CraftHubMacCore", .product(name: "YunleAuth", package: "ylf"),
        .product(name: "YunleAuthBrowser", package: "ylf"),
      ],
      swiftSettings: [.swiftLanguageMode(.v5)]),
    .executableTarget(
      name: "CraftHubMac",
      dependencies: [
        "CraftHubMacCore", "YunleAccountHost", .product(name: "Sparkle", package: "Sparkle"),
        .product(name: "SwiftTerm", package: "SwiftTerm"),
        .product(name: "YunleAuth", package: "ylf"),
        .product(name: "YunleAccountUI", package: "ylf"),
      ],
      resources: [
        .copy("Resources/EnvironmentIcons"),
        .copy("Resources/ThirdPartyLicenses"), .copy("Resources/BrowserImport"), .copy("Resources/RepositoryIcons"),
        .copy("Resources/yunlefun-todo.png"),
      ],
      swiftSettings: [.swiftLanguageMode(.v5)],
      linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]),
    .testTarget(
      name: "CraftHubMacCoreTests", dependencies: ["CraftHubMacCore"], swiftSettings: [.swiftLanguageMode(.v5)]),
    .testTarget(
      name: "CraftHubMacTests",
      dependencies: [
        "CraftHubMac", "CraftHubMacCore", "YunleAccountHost", .product(name: "SwiftTerm", package: "SwiftTerm"),
        .product(name: "YunleAuth", package: "ylf"),
      ],
      swiftSettings: [.swiftLanguageMode(.v5)]),
  ]
)

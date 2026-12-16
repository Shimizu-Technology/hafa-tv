// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HafaTVPairing",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "HafaTVPairing", targets: ["HafaTVPairing"]),
        .library(name: "HafaTVOperator", targets: ["HafaTVOperator"]),
        .executable(name: "HafaTVOperatorApp", targets: ["HafaTVOperatorApp"])
    ],
    targets: [
        .target(name: "HafaTVPairing"),
        .target(name: "HafaTVOperator"),
        .executableTarget(name: "HafaTVOperatorApp", dependencies: ["HafaTVOperator"]),
        .testTarget(name: "HafaTVPairingTests", dependencies: ["HafaTVPairing"]),
        .testTarget(name: "HafaTVOperatorTests", dependencies: ["HafaTVOperator"])
    ]
)

// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HafaTVPairing",
    platforms: [.macOS(.v13)],
    products: [.library(name: "HafaTVPairing", targets: ["HafaTVPairing"])],
    targets: [
        .target(name: "HafaTVPairing"),
        .testTarget(name: "HafaTVPairingTests", dependencies: ["HafaTVPairing"])
    ]
)

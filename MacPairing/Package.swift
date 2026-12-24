// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HafaTVPairing",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "hafa-tv-home", targets: ["HafaTVHome"]),
        .executable(name: "hafa-photo-convert", targets: ["HafaPhotoConvert"]),
        .library(name: "HafaTVPairing", targets: ["HafaTVPairing"]),
        .library(name: "HafaTVOperator", targets: ["HafaTVOperator"]),
        // Optional pairing flow. The rehearsal app below does not link it.
        .library(name: "HafaTVOperatorPairing", targets: ["HafaTVOperatorPairing"]),
        .executable(name: "HafaTVPairedOperatorApp", targets: ["HafaTVPairedOperatorApp"]),
        .executable(name: "HafaTVOperatorApp", targets: ["HafaTVOperatorApp"])
    ],
    targets: [
        .target(name: "HafaTVPairing"),
        .executableTarget(name: "HafaTVHome", dependencies: ["HafaTVOperatorPairing", "HafaTVPairing", "HafaTVOperator"]),
        .testTarget(name: "HafaTVHomeTests", dependencies: ["HafaTVHome", "HafaTVPairing", "HafaTVOperatorPairing", "HafaTVOperator"]),
        .executableTarget(name: "HafaPhotoConvert"),
        .testTarget(
            name: "HafaPhotoConvertTests",
            dependencies: ["HafaPhotoConvert"],
            resources: [.copy("Fixtures")]
        ),
        .target(name: "HafaTVOperator"),
        .target(name: "HafaTVOperatorPairing", dependencies: ["HafaTVPairing", "HafaTVOperator"]),
        .executableTarget(name: "HafaTVPairedOperatorApp", dependencies: ["HafaTVOperatorPairing", "HafaTVPairing", "HafaTVOperator"]),
        .executableTarget(name: "HafaTVOperatorApp", dependencies: ["HafaTVOperator"]),
        .testTarget(name: "HafaTVPairingTests", dependencies: ["HafaTVPairing"]),
        .testTarget(name: "HafaTVOperatorTests", dependencies: ["HafaTVOperator"]),
        .testTarget(name: "HafaTVOperatorPairingTests", dependencies: ["HafaTVOperatorPairing", "HafaTVPairing", "HafaTVOperator"])
    ]
)

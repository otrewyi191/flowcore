#requires -Version 7.3
# Prerequisites: pnpm, rustup (both Linux musl targets), cargo-zigbuild, Zig, Docker Buildx.
# The resulting multi-platform archive can be transferred and loaded without a registry.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$target = Join-Path $PSScriptRoot 'backend/target'
$output = Join-Path $target 'p2-linux'
$context = Join-Path $target 'image-context'
$version = 'p3.6'
$archive = Join-Path $target "flowcore-$version.tar"
$previousStrip = $env:CARGO_PROFILE_RELEASE_STRIP
Push-Location -LiteralPath (Join-Path $PSScriptRoot 'frontend')
try {
    pnpm install --frozen-lockfile
    pnpm build
    Set-Location -LiteralPath (Join-Path $PSScriptRoot 'backend')
    $env:CARGO_PROFILE_RELEASE_STRIP = 'symbols'
    cargo zigbuild --locked --release --target-dir $output --target x86_64-unknown-linux-musl --target aarch64-unknown-linux-musl
    foreach ($platform in @('amd64', 'arm64')) {
        $cpu = if ($platform -eq 'amd64') { 'x86_64' } else { 'aarch64' }
        $directory = Join-Path $context $platform
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
        Copy-Item -LiteralPath (Join-Path $output "$cpu-unknown-linux-musl/release/flowcore") -Destination $directory
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $context 'data') | Out-Null
    $builtAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $revision = ''
    if (Get-Command git -ErrorAction SilentlyContinue) {
        try {
            if (!(git status --porcelain)) {
                $revision = git rev-parse HEAD
            }
        } catch {
            # Source archives can be built without a Git checkout.
        }
    }
    docker buildx build --network none --platform linux/amd64,linux/arm64 --provenance=false `
        --build-arg "FLOWCORE_BUILD_REVISION=$revision" --build-arg "FLOWCORE_BUILT_AT=$builtAt" `
        --tag "flowcore:$version" --file (Join-Path $PSScriptRoot 'Dockerfile') --output "type=oci,dest=$archive" $context
    Write-Output "docker load --input `"$archive`""
} finally {
    $env:CARGO_PROFILE_RELEASE_STRIP = $previousStrip
    Pop-Location
}

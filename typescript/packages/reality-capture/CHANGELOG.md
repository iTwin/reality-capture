# Change Log - @itwin/reality-capture

## 1.12.0

### Minor Changes

- a4ddaba: Improve bucket and reality data upload/download with streaming I/O, bounded parallel transfers, cooperative cancellation, atomic downloads, server-side prefix filtering, and path traversal protection.
- f9b5a02: Add MeshOptimization job specifications and Conversion service routing.
- ff3c99e: Add specifications for TrainingO2D jobs with the `objects2Ds` training input.
- 7eac7ae: Expose browser-compatible `RealityDataHandler` and `BucketDataHandler` in the web entry point with universal `uploadBlobs` and `downloadBlobs` methods supporting `Blob`/`File`/`ArrayBuffer`/`Uint8Array`, streaming downloads, `AbortSignal` cancellation, blob filtering, and coalesced SAS refresh.

### Patch Changes

- ca9ce58: Version-only release to configure npm trusted publishing.
- 2263efb: Fix reality data search filter serialization to match the documented API formats.
- 172b155: Include the SDK version in the TypeScript SDK User-Agent header.

## 1.11.0

### Minor Changes

- 7bdb791: Add thermal map options to OrthoDSM exports.

## 1.10.5

### Patch Changes

- d2565ec: Fix eslint parser & plugin security issue

## 1.10.4

### Patch Changes

- 306f85b: Fix serialize-javascript dep security issue (Upgrade mocha from 11.8 to 12.0)

## 1.10.3

### Patch Changes

- bc8a0cc: Add authoring in reality data upload. Remove cost estimation and other minor fixes.

## 1.10.2

### Patch Changes

- 5d55b5a: Fix Reality Management trailing slash issue

## 1.10.1

Fri, 06 Nov 2026 10:28:45 GMT

### Patches

- Export missing detectors and eval_s3d modules, fix download error codes (DownloadInterrupted/DownloadFailure) and remove unused class-validator dependency (110406974+dbiguenet@users.noreply.github.com)
## 1.10.0

Wed, 04 Nov 2026 13:17:45 GMT

### Minor changes

- Add new mesh options (5690282+cnovel@users.noreply.github.com)
- Add RAD Gaussian Splats format, PointTransformerV3 Segmentation3D training model. Fix reality data and bucket data download (110406974+dbiguenet@users.noreply.github.com)

## 1.9.0

Thu, 15 Oct 2026 13:36:23 GMT

### Minor changes

- Add new gaussian splats formats (LCC2 and SOG) (5690282+cnovel@users.noreply.github.com)
- Add support for jobs ClearanceFootprint and ClearanceChecker (5690282+cnovel@users.noreply.github.com)

## 1.8.0

Mon, 21 Sep 2026 13:23:38 GMT

### Minor changes

- Add Conversion jobs (#277) (110406974+dbiguenet@users.noreply.github.com)

## 1.7.0

Fri, 11 Sep 2026 15:28:46 GMT

### Minor changes

- Initial Reality Capture release (110406974+dbiguenet@users.noreply.github.com)

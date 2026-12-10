import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  _DataHandlerCore,
  BucketDataHandler as BaseBucketDataHandler,
  RealityDataHandler as BaseRealityDataHandler,
  type ProgressHook,
} from "./data_handler.base";
import { Response } from "./response";

export type { ProgressHook };

class _NodeDataHandler {
  static _validateSourcePath(src: string): Response<null> | null {
    try {
      fs.lstatSync(src);
      return null;
    } catch (err: any) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        return new Response<null>(
          400,
          {
            error: {
              code: "InvalidSourcePath",
              message: `Source path does not exist: ${src}`,
            },
          },
          null,
        );
      }
      return new Response<null>(
        500,
        {
          error: {
            code: "UploadFailure",
            message: `Upload failed: ${err}.`,
          },
        },
        null,
      );
    }
  }

  static _getFilesAndSizes(srcPath: string): Array<[string, number]> {
    const srcStats = fs.lstatSync(srcPath);
    if (srcStats.isSymbolicLink()) return [];

    if (srcStats.isFile()) return [[path.basename(srcPath), srcStats.size]];

    if (srcStats.isDirectory()) {
      const filesTuple: Array<[string, number]> = [];
      const walk = (dir: string) => {
        for (const item of fs.readdirSync(dir)) {
          const fullPath = path.join(dir, item);
          const itemStats = fs.lstatSync(fullPath);
          if (itemStats.isSymbolicLink()) continue; // Discard symbolic links for security reasons

          if (itemStats.isDirectory()) {
            walk(fullPath);
          } else if (itemStats.isFile()) {
            // Blob names always use "/", whatever the local OS separator is
            filesTuple.push([path.relative(srcPath, fullPath).split(path.sep).join("/"), itemStats.size]);
          }
        }
      };
      walk(srcPath);
      return filesTuple;
    }

    return [];
  }

  static _resolveExistingRealpath(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    const missingSegments: string[] = [];
    let current = resolved;
    let parent = path.dirname(current);
    while (current !== parent) {
      try {
        return path.join(fs.realpathSync(current), ...missingSegments);
      } catch (err: any) {
        if (!err || err.code !== "ENOENT") {
          throw err;
        }
        missingSegments.unshift(path.basename(current));
        current = parent;
        parent = path.dirname(current);
      }
    }
    try {
      return path.join(fs.realpathSync(current), ...missingSegments);
    } catch {
      return resolved;
    }
  }

  static _resolveDownloadPath(
    dst: string,
    relPath: string,
    baseDir?: string,
    checkedPaths?: Set<string>,
  ): string {
    const resolvedBase = baseDir ?? _NodeDataHandler._resolveExistingRealpath(dst);
    const normalizedRel = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!normalizedRel) {
      throw new Error(`Invalid download path outside destination directory: ${relPath}`);
    }
    const segments = normalizedRel.split("/");
    const candidate = path.resolve(resolvedBase, ...segments);
    const relative = path.relative(resolvedBase, candidate);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`Invalid download path outside destination directory: ${relPath}`);
    }
    // Reject any existing symlink or junction along the relative path inside dst
    let current = resolvedBase;
    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment);
      if (checkedPaths?.has(current)) {
        continue;
      }
      try {
        const stats = fs.lstatSync(current);
        if (stats.isSymbolicLink()) {
          throw new Error(`Invalid download path traverses a symbolic link: ${relPath}`);
        }
        checkedPaths?.add(current);
      } catch (err: any) {
        if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
          break;
        }
        throw err;
      }
    }
    return candidate;
  }

  static async downloadData(
    containerUrl: string,
    dst: string,
    src: string,
    progressHook: ProgressHook,
  ): Promise<Response<null>> {
    const client = _DataHandlerCore._createContainerClient(containerUrl);
    const blobs: Array<[string, number]> = [];
    const listOptions = src ? { prefix: src } : undefined;
    for await (const blob of client.listBlobsFlat(listOptions)) {
      if (_DataHandlerCore._matchesPrefix(blob.name, src))
        blobs.push([blob.name, blob.properties.contentLength || 0]);
    }
    const totalSize = blobs.reduce((acc, [, size]) => acc + size, 0);
    const tracker = _DataHandlerCore._createTransferTracker(
      totalSize,
      progressHook,
      "Download interrupted by callback function",
    );

    const downloadBlob = async (blobEntry: [string, number, string]) => {
      const [blobName, blobSize, filePath] = blobEntry;
      const blobClient = client.getBlobClient(blobName);
      const blobTracker = tracker.createBlobTracker();
      const downloadDir = path.dirname(filePath);
      fs.mkdirSync(downloadDir, { recursive: true });
      const tempPath = path.join(downloadDir, `.${crypto.randomUUID()}.tmp`);
      try {
        await blobClient.downloadToFile(tempPath, 0, undefined, {
          abortSignal: tracker.abortController.signal,
          maxRetryRequests: 10,
          onProgress: blobTracker.onProgress,
        });
        blobTracker.checkFinished("Download aborted");
        fs.renameSync(tempPath, filePath);
      } catch (err) {
        try {
          fs.rmSync(tempPath, { force: true });
        } catch {
          // Ignore cleanup errors to preserve the primary download error
        }
        throw err;
      }
      blobTracker.finish(blobSize);
    };

    try {
      const baseDir = _NodeDataHandler._resolveExistingRealpath(dst);
      const checkedPaths = new Set<string>();
      const resolvedBlobs: Array<[string, number, string]> = [];
      const seenDestinations = new Set<string>();
      for (const [blobName, blobSize] of blobs) {
        const relPath =
          blobName === src ? path.posix.basename(src) : blobName.substring(src.length);
        const filePath = _NodeDataHandler._resolveDownloadPath(dst, relPath, baseDir, checkedPaths);
        const destKey =
          process.platform === "win32" || process.platform === "darwin"
            ? filePath.toLowerCase()
            : filePath;
        if (seenDestinations.has(destKey)) {
          throw new Error(`Duplicate download destination path: ${filePath}`);
        }
        seenDestinations.add(destKey);
        resolvedBlobs.push([blobName, blobSize, filePath]);
      }

      const concurrency = _DataHandlerCore._getConcurrency(blobs.map(([, size]) => size));
      await _DataHandlerCore._runWithConcurrency(
        resolvedBlobs,
        concurrency,
        downloadBlob,
        tracker.abortController,
      );
    } catch (err: any) {
      if (tracker.interrupted || err.message === "Download interrupted by callback function") {
        const de = {
          error: {
            code: "DownloadInterrupted",
            message: "Download was interrupted by user.",
          },
        };
        return new Response(499, de, null);
      } else {
        const de = {
          error: {
            code: "DownloadFailure",
            message: `Download failed: ${err}.`,
          },
        };
        return new Response(500, de, null);
      }
    }
    return new Response(200, null, null);
  }

  static async uploadData(
    containerUrl: string,
    src: string,
    realityDataDst: string,
    progressHook: ProgressHook,
  ): Promise<Response<null>> {
    const validationError = _NodeDataHandler._validateSourcePath(src);
    if (validationError) return validationError;
    const isDirectory = fs.lstatSync(src).isDirectory();
    const files = _NodeDataHandler._getFilesAndSizes(src);
    const concurrency = _DataHandlerCore._getConcurrency(files.map(([, size]) => size));
    const blockConcurrency = _DataHandlerCore._getBlockConcurrency(concurrency);
    const totalSize = files.reduce((acc, [, size]) => acc + size, 0);
    const tracker = _DataHandlerCore._createTransferTracker(
      totalSize,
      progressHook,
      "Upload interrupted by callback function",
    );
    const client = _DataHandlerCore._createContainerClient(containerUrl);

    const uploadFile = async (fileTuple: [string, number]) => {
      const [fileName, fileSize] = fileTuple;
      const filePath = isDirectory ? path.join(src, fileName) : src;
      const blockBlobClient = client.getBlockBlobClient(
        _DataHandlerCore._joinBlobPath(realityDataDst, fileName),
      );
      const blobTracker = tracker.createBlobTracker();
      await blockBlobClient.uploadFile(filePath, {
        abortSignal: tracker.abortController.signal,
        concurrency: blockConcurrency,
        onProgress: blobTracker.onProgress,
        blobHTTPHeaders: { blobContentType: "application/octet-stream" },
      });
      blobTracker.checkFinished();
      blobTracker.finish(fileSize);
    };

    try {
      await _DataHandlerCore._runWithConcurrency(
        files,
        concurrency,
        uploadFile,
        tracker.abortController,
      );
    } catch (err: any) {
      if (tracker.interrupted || err.message === "Upload interrupted by callback function") {
        const de = {
          error: {
            code: "UploadInterrupted",
            message: "Upload was interrupted by user.",
          },
        };
        return new Response(499, de, null);
      } else {
        const de = {
          error: { code: "UploadFailure", message: `Upload failed: ${err}.` },
        };
        return new Response(500, de, null);
      }
    }
    return new Response(200, null, null);
  }
}

export class RealityDataHandler extends BaseRealityDataHandler {
  async uploadData(
    realityDataId: string,
    src: string,
    realityDataDst = "",
    iTwinId?: string,
  ): Promise<Response<null>> {
    const urlResponse = await this._getContainerUrlFromRealityDataId(
      realityDataId,
      iTwinId,
      false,
    );
    if (urlResponse.isError()) {
      return new Response<null>(urlResponse.status_code, urlResponse.error);
    }
    return this._withAuthoring(realityDataId, () =>
      _NodeDataHandler.uploadData(
        urlResponse.value!._links.containerUrl.href,
        src,
        realityDataDst,
        this._progressHook,
      ),
    );
  }

  async downloadData(
    realityDataId: string,
    dst: string,
    realityDataSrc = "",
    iTwinId?: string,
  ): Promise<Response<null>> {
    const urlResponse = await this._getContainerUrlFromRealityDataId(
      realityDataId,
      iTwinId,
      true,
    );
    if (urlResponse.isError()) {
      return new Response<null>(urlResponse.status_code, urlResponse.error);
    }
    return await _NodeDataHandler.downloadData(
      urlResponse.value!._links.containerUrl.href,
      dst,
      realityDataSrc,
      this._progressHook,
    );
  }
}

export class BucketDataHandler extends BaseBucketDataHandler {
  async uploadData(
    itwinId: string,
    src: string,
    bucketDst = "",
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return await _NodeDataHandler.uploadData(
      r.value!._links.containerUrl.href,
      src,
      bucketDst,
      this._progressHook,
    );
  }

  async downloadData(
    itwinId: string,
    dst: string,
    bucketSrc = "",
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return await _NodeDataHandler.downloadData(
      r.value!._links.containerUrl.href,
      dst,
      bucketSrc,
      this._progressHook,
    );
  }
}

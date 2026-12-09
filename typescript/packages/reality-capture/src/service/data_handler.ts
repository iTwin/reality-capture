import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ContainerClient } from "@azure/storage-blob";
import type { AuthorizationClient } from "./auth";
import { DetailedError } from "./error";
import { Response } from "./response";
import { RealityCaptureService } from "./service";
import { BucketResponse } from "./bucket";
import { ContainerDetails, RealityData, RealityDataUpdate } from "./reality_data";

type ProgressHook = ((percent: number) => boolean) | null;

class _DataHandler {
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

  static _getConcurrency(files: Array<[string, number]>): number {
    if (files.length === 0) return 0;
    const sizeThreshold = 5 * 1024 * 1024; // 5 MiB
    const nbSmallFiles = files.filter(
      ([, size]) => size <= sizeThreshold,
    ).length;
    return Math.min(files.length, 32, 4 + Math.floor(nbSmallFiles / 100));
  }

  static async _runWithConcurrency<T>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
    abortController?: AbortController,
  ): Promise<void> {
    if (items.length === 0) return;
    const workerCount = Math.max(1, Math.min(concurrency, items.length));
    let nextIndex = 0;
    let firstError: unknown;
    let hasError = false;

    const runWorker = async () => {
      while (!hasError && nextIndex < items.length) {
        const item = items[nextIndex++];
        try {
          await worker(item);
        } catch (err) {
          if (!hasError) {
            hasError = true;
            firstError = err;
            abortController?.abort();
          }
          return;
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    if (hasError) {
      throw firstError;
    }
  }

  static _matchesPrefix(blobName: string, src: string): boolean {
    if (!src) return true;
    if (src.endsWith("/")) return blobName.startsWith(src);
    return blobName === src || blobName.startsWith(`${src}/`);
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
    const resolvedBase = baseDir ?? _DataHandler._resolveExistingRealpath(dst);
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

  static _createContainerClient(containerUrl: string): ContainerClient {
    return new ContainerClient(containerUrl, undefined, {
      retryOptions: {
        maxTries: 10,
        retryDelayInMs: 1_000,
        maxRetryDelayInMs: 30_000,
      },
    });
  }

  static async downloadData(
    containerUrl: string,
    dst: string,
    src: string,
    progressHook: ProgressHook,
  ): Promise<Response<null>> {
    const client = _DataHandler._createContainerClient(containerUrl);
    const blobs: Array<[string, number]> = [];
    const listOptions = src ? { prefix: src } : undefined;
    for await (const blob of client.listBlobsFlat(listOptions)) {
      if (_DataHandler._matchesPrefix(blob.name, src))
        blobs.push([blob.name, blob.properties.contentLength || 0]);
    }
    const totalSize = blobs.reduce((acc, [, size]) => acc + size, 0);
    let transferredBytes = 0;
    let interrupted = false;
    const abortController = new AbortController();

    const reportProgress = (percent: number, throwOnCancel = true) => {
      if (progressHook && !interrupted) {
        if (!progressHook(percent)) {
          interrupted = true;
          abortController.abort();
          if (throwOnCancel) {
            throw new Error("Download interrupted by callback function");
          }
        }
      }
    };

    const downloadBlob = async (blobEntry: [string, number, string]) => {
      const [blobName, blobSize, filePath] = blobEntry;
      const blobClient = client.getBlobClient(blobName);
      let reportedProgress = false;
      let fileLoaded = 0;
      const downloadDir = path.dirname(filePath);
      fs.mkdirSync(downloadDir, { recursive: true });
      const tempPath = path.join(downloadDir, `.${crypto.randomUUID()}.tmp`);
      try {
        await blobClient.downloadToFile(tempPath, 0, undefined, {
          abortSignal: abortController.signal,
          maxRetryRequests: 10,
          onProgress: (ev) => {
            reportedProgress = true;
            const delta = ev.loadedBytes - fileLoaded;
            fileLoaded = ev.loadedBytes;
            transferredBytes += delta;
            const percent =
              totalSize > 0
                ? Math.min(100, Math.max(0, (transferredBytes / totalSize) * 100))
                : 100;
            reportProgress(percent, false);
          },
        });
        if (interrupted) {
          throw new Error("Download interrupted by callback function");
        }
        if (abortController.signal.aborted) {
          throw new Error("Download aborted");
        }
        if (!reportedProgress && totalSize === 0) {
          reportProgress(100);
        }
        fs.renameSync(tempPath, filePath);
      } catch (err) {
        try {
          fs.rmSync(tempPath, { force: true });
        } catch {
          // Ignore cleanup errors to preserve the primary download error
        }
        throw err;
      }
      transferredBytes += blobSize - fileLoaded;
    };

    try {
      const baseDir = _DataHandler._resolveExistingRealpath(dst);
      const checkedPaths = new Set<string>();
      const resolvedBlobs: Array<[string, number, string]> = [];
      const seenDestinations = new Set<string>();
      for (const [blobName, blobSize] of blobs as Array<[string, number]>) {
        const relPath =
          blobName === src ? path.posix.basename(src) : blobName.substring(src.length);
        const filePath = _DataHandler._resolveDownloadPath(dst, relPath, baseDir, checkedPaths);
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

      const concurrency = _DataHandler._getConcurrency(blobs);
      await _DataHandler._runWithConcurrency(
        resolvedBlobs,
        concurrency,
        downloadBlob,
        abortController,
      );
    } catch (err: any) {
      if (interrupted || err.message === "Download interrupted by callback function") {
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
    const validationError = _DataHandler._validateSourcePath(src);
    if (validationError) return validationError;
    const isDirectory = fs.lstatSync(src).isDirectory();
    const files = _DataHandler._getFilesAndSizes(src);
    const concurrency = _DataHandler._getConcurrency(files);
    const blockConcurrency = Math.min(16, Math.max(1, Math.floor(32 / Math.max(1, concurrency))));
    const totalSize = files.reduce((acc, [, size]) => acc + size, 0);
    let transferredBytes = 0;
    let interrupted = false;
    const abortController = new AbortController();
    const client = _DataHandler._createContainerClient(containerUrl);

    const reportProgress = (percent: number, throwOnCancel = true) => {
      if (progressHook && !interrupted) {
        if (!progressHook(percent)) {
          interrupted = true;
          abortController.abort();
          if (throwOnCancel) {
            throw new Error("Upload interrupted by callback function");
          }
        }
      }
    };

    const uploadFile = async (fileTuple: [string, number]) => {
      const [fileName, fileSize] = fileTuple;
      const filePath = isDirectory ? path.join(src, fileName) : src;
      const blockBlobClient = client.getBlockBlobClient(
        path.posix.join(realityDataDst, fileName),
      );
      let reportedProgress = false;
      let fileLoaded = 0;
      await blockBlobClient.uploadFile(filePath, {
        abortSignal: abortController.signal,
        concurrency: blockConcurrency,
        onProgress: (ev) => {
          reportedProgress = true;
          const delta = ev.loadedBytes - fileLoaded;
          fileLoaded = ev.loadedBytes;
          transferredBytes += delta;
          const percent =
            totalSize > 0
              ? Math.min(100, Math.max(0, (transferredBytes / totalSize) * 100))
              : 100;
          reportProgress(percent, false);
        },
        blobHTTPHeaders: { blobContentType: "application/octet-stream" },
      });
      if (interrupted) {
        throw new Error("Upload interrupted by callback function");
      }
      if (!reportedProgress && totalSize === 0) {
        reportProgress(100);
      }
      transferredBytes += fileSize - fileLoaded;
    };

    try {
      await _DataHandler._runWithConcurrency(
        files,
        concurrency,
        uploadFile,
        abortController,
      );
    } catch (err: any) {
      if (interrupted || err.message === "Upload interrupted by callback function") {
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

  static async listData(containerUrl: string): Promise<Response<string[]>> {
    try {
      const client = _DataHandler._createContainerClient(containerUrl);
      const blobNames: string[] = [];
      for await (const blob of client.listBlobsFlat()) {
        blobNames.push(blob.name);
      }
      return new Response(200, null, blobNames);
    } catch (err: any) {
      const de = {
        error: {
          code: "ListFailure",
          message: `List failed: ${err}.`,
        },
      };
      return new Response<string[]>(500, de, null);
    }
  }

  static async deleteData(
    containerUrl: string,
    filesToDelete: string[],
  ): Promise<Response<null>> {
    const client = _DataHandler._createContainerClient(containerUrl);
    const failed: string[] = [];
    for (const file of filesToDelete) {
      try {
        await client.deleteBlob(file);
      } catch (_e) {
        failed.push(file);
      }
    }
    const detailsArray = failed.map((fail) => ({
      code: "DeletionFailed",
      message: "Failed to delete a file",
      target: fail,
    }));
    if (!failed.length) {
      return new Response(204, null, null);
    }
    const detailedError = {
      code: "DeletionFailed",
      message: "Failed to delete one or multiple files",
      details: detailsArray,
    } as DetailedError;
    return new Response(400, { error: detailedError }, null);
  }
}

export class RealityDataHandler {
  private _realityCaptureService: RealityCaptureService;
  private _progressHook: ProgressHook;

  constructor(authorizationClient: AuthorizationClient, kwargs?: any) {
    const env = kwargs?.env;
    this._realityCaptureService = new RealityCaptureService(
      authorizationClient,
      { env },
    );
    this._progressHook = null;
  }

  private async _getContainerUrlFromRealityDataId(
    realitydataId: string,
    iTwinId?: string,
    readOnly: boolean = true,
  ): Promise<Response<ContainerDetails>> {
    if (!readOnly) {
      return this._realityCaptureService.getRealityDataWriteAccess(
        realitydataId,
        iTwinId,
      );
    }
    return this._realityCaptureService.getRealityDataReadAccess(
      realitydataId,
      iTwinId,
    );
  }

  private async _setAuthoring(
    realityDataId: string,
    authoring: boolean,
  ): Promise<Response<RealityData>> {
    const update: RealityDataUpdate = { authoring };
    return this._realityCaptureService.updateRealityData(update, realityDataId);
  }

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
    const authoringResponse = await this._setAuthoring(realityDataId, true);
    if (authoringResponse.isError()) {
      return new Response<null>(authoringResponse.status_code, authoringResponse.error);
    }
    let resp: Response<null> | undefined;
    let uploadFailedWithException = false;
    let resetResponse: Response<RealityData> | undefined;
    let resetError: unknown;
    try {
      resp = await _DataHandler.uploadData(
        urlResponse.value!._links.containerUrl.href,
        src,
        realityDataDst,
        this._progressHook,
      );
    } catch (err) {
      uploadFailedWithException = true;
      throw err;
    } finally {
      try {
        resetResponse = await this._setAuthoring(realityDataId, false);
      } catch (err) {
        if (!uploadFailedWithException && (!resp || !resp.isError())) {
          resetError = err;
        }
      }
    }
    if (resetError !== undefined) {
      throw resetError;
    }
    if (!resp.isError() && resetResponse && resetResponse.isError()) {
      return new Response<null>(resetResponse.status_code, resetResponse.error);
    }
    return resp;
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
    return await _DataHandler.downloadData(
      urlResponse.value!._links.containerUrl.href,
      dst,
      realityDataSrc,
      this._progressHook,
    );
  }

  async listData(
    realityDataId: string,
    iTwinId?: string,
  ): Promise<Response<string[]>> {
    const urlResponse = await this._getContainerUrlFromRealityDataId(
      realityDataId,
      iTwinId,
      true,
    );
    if (urlResponse.isError()) {
      return new Response<string[]>(
        urlResponse.status_code,
        urlResponse.error,
        [],
      );
    }
    return await _DataHandler.listData(
      urlResponse.value!._links.containerUrl.href,
    );
  }

  async deleteData(
    realityDataId: string,
    filesToDelete: string[],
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
    return await _DataHandler.deleteData(
      urlResponse.value!._links.containerUrl.href,
      filesToDelete,
    );
  }

  setProgressHook(hook: ProgressHook): void {
    this._progressHook = hook;
  }
}

export class BucketDataHandler {
  private _service: RealityCaptureService;
  private _progressHook: ProgressHook;

  constructor(authorizationClient: AuthorizationClient, kwargs?: any) {
    this._service = new RealityCaptureService(authorizationClient, kwargs);
    this._progressHook = null;
  }

  private async _getBucket(itwinId: string): Promise<Response<BucketResponse>> {
    return await this._service.getBucket(itwinId);
  }

  async uploadData(
    itwinId: string,
    src: string,
    bucketDst = "",
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return await _DataHandler.uploadData(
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
    return await _DataHandler.downloadData(
      r.value!._links.containerUrl.href,
      dst,
      bucketSrc,
      this._progressHook,
    );
  }

  async listData(itwinId: string): Promise<Response<string[]>> {
    const r = await this._getBucket(itwinId);
    if (r.isError())
      return new Response<string[]>(r.status_code, r.error, null);
    return await _DataHandler.listData(r.value!._links.containerUrl.href);
  }

  async deleteData(
    itwinId: string,
    filesToDelete: string[],
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return await _DataHandler.deleteData(
      r.value!._links.containerUrl.href,
      filesToDelete,
    );
  }

  setProgressHook(hook: ProgressHook): void {
    this._progressHook = hook;
  }
}

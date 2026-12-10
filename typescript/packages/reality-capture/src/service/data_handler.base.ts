import { type BlobDownloadResponseParsed, ContainerClient } from "@azure/storage-blob";
import type { AuthorizationClient } from "./auth";
import { DetailedError } from "./error";
import { Response } from "./response";
import { RealityCaptureService } from "./service";
import { BucketResponse } from "./bucket";
import { ContainerDetails, RealityData, RealityDataUpdate } from "./reality_data";

export type ProgressHook = ((percent: number) => boolean) | null;

export type BlobUploadData = Blob | ArrayBuffer | Uint8Array;

export interface UploadBlobInput {
  /** Destination blob name (relative to optional `dst` prefix), using "/" separators. */
  name: string;
  /** Binary payload to upload (browser File/Blob, ArrayBuffer, or Uint8Array). */
  data: BlobUploadData;
  /** Optional MIME content type; defaults to `data.type` (for Blob/File) or `"application/octet-stream"`. */
  contentType?: string;
}

export interface TransferOptions {
  /** Optional external AbortSignal to cancel the transfer. */
  abortSignal?: AbortSignal;
  /** Optional predicate to filter blobs during download (e.g. skip `.thumbnail` files). */
  filter?: (blobName: string) => boolean;
}

export interface BlobProgressTracker {
  onProgress: (ev: { loadedBytes: number }) => void;
  reset: () => void;
  checkFinished: (abortMessage?: string) => void;
  finish: (expectedSize: number) => void;
}

export interface TransferTracker {
  readonly abortController: AbortController;
  readonly interrupted: boolean;
  reportProgress: (percent: number, throwOnCancel?: boolean) => void;
  createBlobTracker: () => BlobProgressTracker;
  dispose: () => void;
}

export class _DataHandlerCore {
  static _getConcurrency(sizes: number[]): number {
    if (sizes.length === 0) return 0;
    const sizeThreshold = 5 * 1024 * 1024; // 5 MiB
    const nbSmallFiles = sizes.filter((size) => size <= sizeThreshold).length;
    return Math.min(sizes.length, 32, 4 + Math.floor(nbSmallFiles / 100));
  }

  static _getBlockConcurrency(concurrency: number): number {
    return Math.min(16, Math.max(1, Math.floor(32 / Math.max(1, concurrency))));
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

  static _joinBlobPath(prefix: string, name: string): string {
    const cleanPrefix = prefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const cleanName = name.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanPrefix) return cleanName;
    if (!cleanName) return cleanPrefix;
    return `${cleanPrefix}/${cleanName}`;
  }

  static _getRelativeBlobName(blobName: string, src: string): string {
    if (blobName === src) {
      const idx = src.lastIndexOf("/");
      return idx >= 0 ? src.substring(idx + 1) : src;
    }
    return blobName.substring(src.length).replace(/^\/+/, "");
  }

  static _getBlobDataSize(data: BlobUploadData): number {
    return data instanceof Blob ? data.size : data.byteLength;
  }

  static _getBlobContentType(blob: UploadBlobInput): string {
    if (blob.contentType) return blob.contentType;
    if (blob.data instanceof Blob && blob.data.type) return blob.data.type;
    return "application/octet-stream";
  }

  static _isAuthError(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const statusCode = (err as { statusCode?: number }).statusCode;
    return statusCode === 401 || statusCode === 403;
  }

  static _createClientManager(
    initialUrl: string,
    refreshUrl?: () => Promise<string>,
  ): {
    getClient: () => ContainerClient;
    refreshClient: (failedClient: ContainerClient) => Promise<ContainerClient | null>;
  } {
    let currentClient = _DataHandlerCore._createContainerClient(initialUrl);
    let inflightRefresh: Promise<ContainerClient> | null = null;

    return {
      getClient: () => currentClient,
      refreshClient: async (failedClient: ContainerClient) => {
        if (!refreshUrl) return null;
        if (currentClient !== failedClient) {
          return currentClient;
        }
        if (!inflightRefresh) {
          inflightRefresh = refreshUrl()
            .then((newUrl) => {
              currentClient = _DataHandlerCore._createContainerClient(newUrl);
              return currentClient;
            })
            .finally(() => {
              inflightRefresh = null;
            });
        }
        return inflightRefresh;
      },
    };
  }

  static async _downloadResponseToBlob(response: BlobDownloadResponseParsed): Promise<Blob> {
    if (response.blobBody) {
      return await response.blobBody;
    }
    const stream = response.readableStreamBody;
    if (stream) {
      const chunks: BlobPart[] = [];
      for await (const chunk of stream as AsyncIterable<Uint8Array | string>) {
        chunks.push(
          typeof chunk === "string"
            ? new TextEncoder().encode(chunk)
            : new Uint8Array(chunk),
        );
      }
      return new Blob(chunks);
    }
    throw new Error("Blob download returned no body");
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

  static _createTransferTracker(
    totalSize: number,
    progressHook: ProgressHook,
    interruptMessage: string,
    externalSignal?: AbortSignal,
  ): TransferTracker {
    let transferredBytes = 0;
    let interrupted = false;
    const abortController = new AbortController();

    const onExternalAbort = () => {
      interrupted = true;
      abortController.abort();
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const reportProgress = (percent: number, throwOnCancel = true) => {
      if (progressHook && !interrupted) {
        if (!progressHook(percent)) {
          interrupted = true;
          abortController.abort();
          if (throwOnCancel) {
            throw new Error(interruptMessage);
          }
        }
      }
    };

    return {
      abortController,
      get interrupted() {
        return interrupted;
      },
      reportProgress,
      dispose: () => {
        externalSignal?.removeEventListener("abort", onExternalAbort);
      },
      createBlobTracker(): BlobProgressTracker {
        let reportedProgress = false;
        let fileLoaded = 0;
        return {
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
          reset: () => {
            transferredBytes -= fileLoaded;
            fileLoaded = 0;
            reportedProgress = false;
          },
          checkFinished: (abortMessage?: string) => {
            if (interrupted) {
              throw new Error(interruptMessage);
            }
            if (abortMessage && abortController.signal.aborted) {
              throw new Error(abortMessage);
            }
            if (!reportedProgress && totalSize === 0) {
              reportProgress(100);
            }
          },
          finish: (expectedSize: number) => {
            transferredBytes += expectedSize - fileLoaded;
          },
        };
      },
    };
  }

  static async _listMatchingBlobs(
    client: ContainerClient,
    src: string,
    abortSignal?: AbortSignal,
  ): Promise<Array<[string, number]>> {
    if (abortSignal?.aborted) {
      throw new Error("Download interrupted by callback function");
    }
    const listOptions = src || abortSignal
      ? {
        ...(src ? { prefix: src } : {}),
        ...(abortSignal ? { abortSignal } : {}),
      }
      : undefined;
    const blobs: Array<[string, number]> = [];
    for await (const blob of client.listBlobsFlat(listOptions)) {
      if (_DataHandlerCore._matchesPrefix(blob.name, src)) {
        blobs.push([blob.name, blob.properties.contentLength || 0]);
      }
    }
    return blobs;
  }

  static async _withAuthRetry(
    clientManager: {
      getClient: () => ContainerClient;
      refreshClient: (failed: ContainerClient) => Promise<ContainerClient | null>;
    },
    tracker: TransferTracker,
    blobTracker: BlobProgressTracker,
    interruptMessage: string,
    fn: (client: ContainerClient) => Promise<void>,
  ): Promise<void> {
    let client = clientManager.getClient();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (tracker.interrupted) {
          throw new Error(interruptMessage);
        }
        await fn(client);
        return;
      } catch (err) {
        if (attempt === 0 && !tracker.interrupted && _DataHandlerCore._isAuthError(err)) {
          const refreshed = await clientManager.refreshClient(client);
          if (refreshed) {
            blobTracker.reset();
            client = refreshed;
            continue;
          }
        }
        throw err;
      }
    }
  }

  static async _runTransfer<T>(
    items: T[],
    sizes: number[],
    progressHook: ProgressHook,
    kind: "Upload" | "Download",
    worker: (item: T, tracker: TransferTracker, concurrency: number) => Promise<void>,
    externalSignal?: AbortSignal,
  ): Promise<Response<null>> {
    const interruptMessage = `${kind} interrupted by callback function`;
    const totalSize = sizes.reduce((acc, size) => acc + size, 0);
    const concurrency = _DataHandlerCore._getConcurrency(sizes);
    const tracker = _DataHandlerCore._createTransferTracker(
      totalSize,
      progressHook,
      interruptMessage,
      externalSignal,
    );
    try {
      if (tracker.interrupted) {
        throw new Error(interruptMessage);
      }
      await _DataHandlerCore._runWithConcurrency(
        items,
        concurrency,
        (item) => worker(item, tracker, concurrency),
        tracker.abortController,
      );
      if (tracker.interrupted) {
        throw new Error(interruptMessage);
      }
      return new Response(200, null, null);
    } catch (err: any) {
      if (tracker.interrupted || err?.message === interruptMessage) {
        return new Response(
          499,
          { error: { code: `${kind}Interrupted`, message: `${kind} was interrupted by user.` } },
          null,
        );
      }
      return new Response(
        500,
        { error: { code: `${kind}Failure`, message: `${kind} failed: ${err}.` } },
        null,
      );
    } finally {
      tracker.dispose();
    }
  }

  static async uploadBlobs(
    containerUrl: string,
    blobs: UploadBlobInput[],
    dst: string,
    progressHook: ProgressHook,
    options?: TransferOptions,
    refreshUrl?: () => Promise<string>,
  ): Promise<Response<null>> {
    const resolved: Array<{ blobName: string; size: number; input: UploadBlobInput }> = [];
    const seenNames = new Set<string>();
    for (const input of blobs) {
      const blobName = _DataHandlerCore._joinBlobPath(dst, input.name);
      if (!blobName) {
        return new Response<null>(
          400,
          { error: { code: "InvalidBlobName", message: "Blob name must not be empty." } },
          null,
        );
      }
      if (seenNames.has(blobName)) {
        return new Response<null>(
          400,
          { error: { code: "InvalidBlobName", message: `Duplicate blob name: ${blobName}` } },
          null,
        );
      }
      seenNames.add(blobName);
      resolved.push({ blobName, size: _DataHandlerCore._getBlobDataSize(input.data), input });
    }

    const clientManager = _DataHandlerCore._createClientManager(containerUrl, refreshUrl);
    return _DataHandlerCore._runTransfer(
      resolved,
      resolved.map((b) => b.size),
      progressHook,
      "Upload",
      async (entry, tracker, concurrency) => {
        const blobTracker = tracker.createBlobTracker();
        const blockConcurrency = _DataHandlerCore._getBlockConcurrency(concurrency);
        const contentType = _DataHandlerCore._getBlobContentType(entry.input);
        await _DataHandlerCore._withAuthRetry(
          clientManager,
          tracker,
          blobTracker,
          "Upload interrupted by callback function",
          async (client) => {
            await client.getBlockBlobClient(entry.blobName).uploadData(entry.input.data, {
              abortSignal: tracker.abortController.signal,
              concurrency: blockConcurrency,
              onProgress: blobTracker.onProgress,
              blobHTTPHeaders: { blobContentType: contentType },
            });
            blobTracker.checkFinished();
            blobTracker.finish(entry.size);
          },
        );
      },
      options?.abortSignal,
    );
  }

  static async downloadBlobs(
    containerUrl: string,
    onBlob: (name: string, blob: Blob) => Promise<void> | void,
    src: string,
    progressHook: ProgressHook,
    options?: TransferOptions,
    refreshUrl?: () => Promise<string>,
  ): Promise<Response<null>> {
    const clientManager = _DataHandlerCore._createClientManager(containerUrl, refreshUrl);
    let blobs: Array<[string, number]>;
    try {
      const client = clientManager.getClient();
      try {
        blobs = await _DataHandlerCore._listMatchingBlobs(client, src, options?.abortSignal);
      } catch (err) {
        if (!options?.abortSignal?.aborted && _DataHandlerCore._isAuthError(err)) {
          const refreshed = await clientManager.refreshClient(client);
          if (refreshed) {
            blobs = await _DataHandlerCore._listMatchingBlobs(refreshed, src, options?.abortSignal);
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
      if (options?.filter) {
        blobs = blobs.filter(([name]) => options.filter!(name));
      }
    } catch (err: any) {
      if (options?.abortSignal?.aborted || err?.message === "Download interrupted by callback function") {
        return new Response(
          499,
          { error: { code: "DownloadInterrupted", message: "Download was interrupted by user." } },
          null,
        );
      }
      return new Response(
        500,
        { error: { code: "DownloadFailure", message: `Download failed: ${err}.` } },
        null,
      );
    }

    return _DataHandlerCore._runTransfer(
      blobs,
      blobs.map(([, size]) => size),
      progressHook,
      "Download",
      async ([blobName, blobSize], tracker) => {
        const relName = _DataHandlerCore._getRelativeBlobName(blobName, src);
        const blobTracker = tracker.createBlobTracker();
        let body!: Blob;
        await _DataHandlerCore._withAuthRetry(
          clientManager,
          tracker,
          blobTracker,
          "Download interrupted by callback function",
          async (client) => {
            const response = await client.getBlobClient(blobName).download(0, undefined, {
              abortSignal: tracker.abortController.signal,
              maxRetryRequests: 10,
              onProgress: blobTracker.onProgress,
            });
            body = await _DataHandlerCore._downloadResponseToBlob(response);
            blobTracker.checkFinished("Download aborted");
          },
        );
        await onBlob(relName, body);
        blobTracker.finish(blobSize);
      },
      options?.abortSignal,
    );
  }

  static async listData(containerUrl: string): Promise<Response<string[]>> {
    try {
      const client = _DataHandlerCore._createContainerClient(containerUrl);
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
    const client = _DataHandlerCore._createContainerClient(containerUrl);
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
  protected _realityCaptureService: RealityCaptureService;
  protected _progressHook: ProgressHook;

  constructor(authorizationClient: AuthorizationClient, kwargs?: any) {
    const env = kwargs?.env;
    this._realityCaptureService = new RealityCaptureService(
      authorizationClient,
      { env },
    );
    this._progressHook = null;
  }

  protected async _getContainerUrlFromRealityDataId(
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

  protected async _setAuthoring(
    realityDataId: string,
    authoring: boolean,
  ): Promise<Response<RealityData>> {
    const update: RealityDataUpdate = { authoring };
    return this._realityCaptureService.updateRealityData(update, realityDataId);
  }

  protected async _withAuthoring<T>(
    realityDataId: string,
    operation: () => Promise<Response<T>>,
  ): Promise<Response<T>> {
    const authoringResponse = await this._setAuthoring(realityDataId, true);
    if (authoringResponse.isError()) {
      return new Response<T>(authoringResponse.status_code, authoringResponse.error);
    }
    let resp: Response<T> | undefined;
    let operationFailedWithException = false;
    let resetResponse: Response<RealityData> | undefined;
    let resetError: unknown;
    try {
      resp = await operation();
    } catch (err) {
      operationFailedWithException = true;
      throw err;
    } finally {
      try {
        resetResponse = await this._setAuthoring(realityDataId, false);
      } catch (err) {
        if (!operationFailedWithException && (!resp || !resp.isError())) {
          resetError = err;
        }
      }
    }
    if (resetError !== undefined) {
      throw resetError;
    }
    if (!resp.isError() && resetResponse && resetResponse.isError()) {
      return new Response<T>(resetResponse.status_code, resetResponse.error);
    }
    return resp;
  }

  private _makeUrlRefresher(
    realityDataId: string,
    iTwinId: string | undefined,
    readOnly: boolean,
  ): () => Promise<string> {
    return async () => {
      const r = await this._getContainerUrlFromRealityDataId(realityDataId, iTwinId, readOnly);
      if (r.isError()) {
        throw new Error(r.error?.error.message ?? `Failed to refresh container URL (${r.status_code})`);
      }
      return r.value!._links.containerUrl.href;
    };
  }

  async uploadBlobs(
    realityDataId: string,
    blobs: UploadBlobInput[],
    realityDataDst = "",
    iTwinId?: string,
    options?: TransferOptions,
  ): Promise<Response<null>> {
    const urlResponse = await this._getContainerUrlFromRealityDataId(realityDataId, iTwinId, false);
    if (urlResponse.isError()) {
      return new Response<null>(urlResponse.status_code, urlResponse.error);
    }
    return this._withAuthoring(realityDataId, () =>
      _DataHandlerCore.uploadBlobs(
        urlResponse.value!._links.containerUrl.href,
        blobs,
        realityDataDst,
        this._progressHook,
        options,
        this._makeUrlRefresher(realityDataId, iTwinId, false),
      ),
    );
  }

  async downloadBlobs(
    realityDataId: string,
    onBlob: (name: string, blob: Blob) => Promise<void> | void,
    realityDataSrc = "",
    iTwinId?: string,
    options?: TransferOptions,
  ): Promise<Response<null>> {
    const urlResponse = await this._getContainerUrlFromRealityDataId(realityDataId, iTwinId, true);
    if (urlResponse.isError()) {
      return new Response<null>(urlResponse.status_code, urlResponse.error);
    }
    return _DataHandlerCore.downloadBlobs(
      urlResponse.value!._links.containerUrl.href,
      onBlob,
      realityDataSrc,
      this._progressHook,
      options,
      this._makeUrlRefresher(realityDataId, iTwinId, true),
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
    return await _DataHandlerCore.listData(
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
    return await _DataHandlerCore.deleteData(
      urlResponse.value!._links.containerUrl.href,
      filesToDelete,
    );
  }

  setProgressHook(hook: ProgressHook): void {
    this._progressHook = hook;
  }
}

export class BucketDataHandler {
  protected _service: RealityCaptureService;
  protected _progressHook: ProgressHook;

  constructor(authorizationClient: AuthorizationClient, kwargs?: any) {
    this._service = new RealityCaptureService(authorizationClient, kwargs);
    this._progressHook = null;
  }

  protected async _getBucket(itwinId: string): Promise<Response<BucketResponse>> {
    return await this._service.getBucket(itwinId);
  }

  private _makeUrlRefresher(itwinId: string): () => Promise<string> {
    return async () => {
      const r = await this._getBucket(itwinId);
      if (r.isError()) {
        throw new Error(r.error?.error.message ?? `Failed to refresh bucket URL (${r.status_code})`);
      }
      return r.value!._links.containerUrl.href;
    };
  }

  async uploadBlobs(
    itwinId: string,
    blobs: UploadBlobInput[],
    bucketDst = "",
    options?: TransferOptions,
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return _DataHandlerCore.uploadBlobs(
      r.value!._links.containerUrl.href,
      blobs,
      bucketDst,
      this._progressHook,
      options,
      this._makeUrlRefresher(itwinId),
    );
  }

  async downloadBlobs(
    itwinId: string,
    onBlob: (name: string, blob: Blob) => Promise<void> | void,
    bucketSrc = "",
    options?: TransferOptions,
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return _DataHandlerCore.downloadBlobs(
      r.value!._links.containerUrl.href,
      onBlob,
      bucketSrc,
      this._progressHook,
      options,
      this._makeUrlRefresher(itwinId),
    );
  }

  async listData(itwinId: string): Promise<Response<string[]>> {
    const r = await this._getBucket(itwinId);
    if (r.isError())
      return new Response<string[]>(r.status_code, r.error, null);
    return await _DataHandlerCore.listData(r.value!._links.containerUrl.href);
  }

  async deleteData(
    itwinId: string,
    filesToDelete: string[],
  ): Promise<Response<null>> {
    const r = await this._getBucket(itwinId);
    if (r.isError()) return new Response(r.status_code, r.error, null);
    return await _DataHandlerCore.deleteData(
      r.value!._links.containerUrl.href,
      filesToDelete,
    );
  }

  setProgressHook(hook: ProgressHook): void {
    this._progressHook = hook;
  }
}

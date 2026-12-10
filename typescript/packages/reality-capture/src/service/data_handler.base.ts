import { ContainerClient } from "@azure/storage-blob";
import type { AuthorizationClient } from "./auth";
import { DetailedError } from "./error";
import { Response } from "./response";
import { RealityCaptureService } from "./service";
import { BucketResponse } from "./bucket";
import { ContainerDetails, RealityData, RealityDataUpdate } from "./reality_data";

export type ProgressHook = ((percent: number) => boolean) | null;

export interface BlobProgressTracker {
  onProgress: (ev: { loadedBytes: number }) => void;
  checkFinished: (abortMessage?: string) => void;
  finish: (expectedSize: number) => void;
}

export interface TransferTracker {
  readonly abortController: AbortController;
  readonly interrupted: boolean;
  reportProgress: (percent: number, throwOnCancel?: boolean) => void;
  createBlobTracker: () => BlobProgressTracker;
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
  ): TransferTracker {
    let transferredBytes = 0;
    let interrupted = false;
    const abortController = new AbortController();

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

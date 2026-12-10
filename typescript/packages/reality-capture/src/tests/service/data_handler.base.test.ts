import { ContainerClient } from "@azure/storage-blob";
import { expect } from "chai";
import sinon from "sinon";
import type { AuthorizationClient } from "../../service/auth";
import { BucketDataHandler, RealityDataHandler } from "../../service/data_handler.base";
import { Response } from "../../service/response";
import { RealityCaptureService } from "../../service/service";

function makeAuthClient(): AuthorizationClient {
  return { getAccessToken: sinon.stub().resolves("token") } as AuthorizationClient;
}

function makeBucketResponse(url = "https://example.test/container?sas=v1") {
  return new Response(200, null, {
    bucket: { iTwinId: "itwin-id" },
    _links: { containerUrl: { href: url } },
  });
}

function makeAccessResponse(url = "https://example.test/container?sas=v1") {
  return new Response(200, null, {
    _links: { containerUrl: { href: url } },
  });
}

function makeBlobIterator(entries: Array<{ name: string; size: number }>) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const entry of entries) {
        yield { name: entry.name, properties: { contentLength: entry.size } };
      }
    },
  };
}

describe("DataHandler.uploadBlobs (browser & universal)", function () {
  afterEach(function () {
    sinon.restore();
  });

  it("uploads Blob, Uint8Array, and ArrayBuffer with normalized paths, content types, and O(1) progress", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());

    const uploaded: Array<{ name: string; contentType: string; size: number }> = [];
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").callsFake((blobName: string) => ({
      uploadData: async (data: Blob | ArrayBuffer | Uint8Array, options?: any) => {
        const size = data instanceof Blob ? data.size : data.byteLength;
        options?.onProgress?.({ loadedBytes: size });
        uploaded.push({
          name: blobName,
          contentType: options?.blobHTTPHeaders?.blobContentType,
          size,
        });
        return {};
      },
    }) as any);

    const progressValues: number[] = [];
    handler.setProgressHook((percent) => {
      progressValues.push(percent);
      return true;
    });

    const blobPayload = new Blob(["hello"], { type: "text/plain" });
    const uint8Payload = new Uint8Array([1, 2, 3, 4]);
    const arrayBufferPayload = new ArrayBuffer(6);

    const res = await handler.uploadBlobs(
      "itwin-id",
      [
        { name: "sub\\a.txt", data: blobPayload },
        { name: "/b.bin", data: uint8Payload, contentType: "application/custom" },
        { name: "c.raw", data: arrayBufferPayload },
      ],
      "/prefix/",
    );

    expect(res.status_code).to.equal(200);
    expect(uploaded).to.deep.equal([
      { name: "prefix/sub/a.txt", contentType: "text/plain", size: 5 },
      { name: "prefix/b.bin", contentType: "application/custom", size: 4 },
      { name: "prefix/c.raw", contentType: "application/octet-stream", size: 6 },
    ]);
    expect(progressValues[progressValues.length - 1]).to.equal(100);
  });

  it("returns 400 InvalidBlobName when a blob name is empty or collides after normalization", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());
    const getBlockBlobClient = sinon.stub(ContainerClient.prototype, "getBlockBlobClient");

    const emptyNameRes = await handler.uploadBlobs("itwin-id", [
      { name: "///", data: new Uint8Array(1) },
    ]);
    expect(emptyNameRes.status_code).to.equal(400);
    expect(emptyNameRes.error?.error.code).to.equal("InvalidBlobName");

    const dupRes = await handler.uploadBlobs("itwin-id", [
      { name: "sub\\a.txt", data: new Uint8Array(1) },
      { name: "sub/a.txt", data: new Uint8Array(2) },
    ]);
    expect(dupRes.status_code).to.equal(400);
    expect(dupRes.error?.error.code).to.equal("InvalidBlobName");
    expect(getBlockBlobClient.called).to.equal(false);
  });

  it("handles empty blob list and 0-byte blobs without onProgress firing", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());

    const emptyRes = await handler.uploadBlobs("itwin-id", []);
    expect(emptyRes.status_code).to.equal(200);

    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadData: sinon.stub().resolves({}),
    } as any);

    const progressValues: number[] = [];
    handler.setProgressHook((percent) => {
      progressValues.push(percent);
      return true;
    });

    const zeroRes = await handler.uploadBlobs("itwin-id", [
      { name: "empty.txt", data: new Uint8Array(0) },
    ]);
    expect(zeroRes.status_code).to.equal(200);
    expect(progressValues).to.deep.equal([100]);
  });

  it("returns 499 UploadInterrupted when external AbortSignal is pre-aborted or aborted mid-upload", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());

    const preAborted = new AbortController();
    preAborted.abort();
    const getBlockBlobClient = sinon.stub(ContainerClient.prototype, "getBlockBlobClient");

    const preRes = await handler.uploadBlobs(
      "itwin-id",
      [{ name: "a.bin", data: new Uint8Array(4) }],
      "",
      { abortSignal: preAborted.signal },
    );
    expect(preRes.status_code).to.equal(499);
    expect(preRes.error?.error.code).to.equal("UploadInterrupted");
    expect(getBlockBlobClient.called).to.equal(false);

    const midController = new AbortController();
    getBlockBlobClient.returns({
      uploadData: async (_data: unknown, options?: any) => {
        midController.abort();
        expect(options?.abortSignal?.aborted).to.equal(true);
        throw new Error("Aborted");
      },
    } as any);

    const midRes = await handler.uploadBlobs(
      "itwin-id",
      [{ name: "a.bin", data: new Uint8Array(4) }],
      "",
      { abortSignal: midController.signal },
    );
    expect(midRes.status_code).to.equal(499);
    expect(midRes.error?.error.code).to.equal("UploadInterrupted");
  });

  it("coalesces concurrent SAS refreshes on 403 and retries once", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    const getBucket = sinon.stub(RealityCaptureService.prototype, "getBucket");
    getBucket.onFirstCall().resolves(makeBucketResponse("https://example.test/container?sas=expired"));
    getBucket.onSecondCall().resolves(makeBucketResponse("https://example.test/container?sas=fresh"));

    let refreshedAttempts = 0;
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").callsFake(function (
      this: ContainerClient,
    ) {
      const isExpired = this.url.includes("sas=expired");
      return {
        uploadData: async (_data: unknown, options?: any) => {
          if (isExpired) {
            options?.onProgress?.({ loadedBytes: 2 });
            const err: any = new Error("SAS expired");
            err.statusCode = 403;
            throw err;
          }
          refreshedAttempts++;
          options?.onProgress?.({ loadedBytes: 4 });
          return {};
        },
      } as any;
    });

    const progressValues: number[] = [];
    handler.setProgressHook((percent) => {
      progressValues.push(percent);
      return true;
    });

    const res = await handler.uploadBlobs("itwin-id", [
      { name: "a.bin", data: new Uint8Array(4) },
      { name: "b.bin", data: new Uint8Array(4) },
      { name: "c.bin", data: new Uint8Array(4) },
    ]);

    expect(res.status_code).to.equal(200);
    expect(getBucket.callCount).to.equal(2); // 1 initial + 1 coalesced refresh
    expect(refreshedAttempts).to.equal(3);
    expect(progressValues[progressValues.length - 1]).to.equal(100);
  });

  it("sets authoring true/false and refreshes write URL on 401 in RealityDataHandler.uploadBlobs", async function () {
    const handler = new RealityDataHandler(makeAuthClient());
    const getWriteAccess = sinon.stub(RealityCaptureService.prototype, "getRealityDataWriteAccess");
    getWriteAccess.onFirstCall().resolves(makeAccessResponse("https://example.test/container?sas=old"));
    getWriteAccess.onSecondCall().resolves(makeAccessResponse("https://example.test/container?sas=new"));
    const updateStub = sinon
      .stub(RealityCaptureService.prototype, "updateRealityData")
      .resolves(new Response(200, null, {} as any));

    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").callsFake(function (
      this: ContainerClient,
    ) {
      const isOld = this.url.includes("sas=old");
      return {
        uploadData: async () => {
          if (isOld) {
            const err: any = new Error("Unauthorized");
            err.statusCode = 401;
            throw err;
          }
          return {};
        },
      } as any;
    });

    const res = await handler.uploadBlobs(
      "rd-id",
      [{ name: "photo.jpg", data: new Uint8Array(5) }],
      "photos",
      "itwin-id",
    );

    expect(res.status_code).to.equal(200);
    expect(getWriteAccess.callCount).to.equal(2);
    expect(updateStub.callCount).to.equal(2);
    expect(updateStub.firstCall.args[0]).to.deep.equal({ authoring: true });
    expect(updateStub.secondCall.args[0]).to.deep.equal({ authoring: false });
  });

  it("propagates access errors and upload failures", async function () {
    const bucketHandler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(403, { error: { code: "Forbidden", message: "Denied" } }, null),
    );
    expect((await bucketHandler.uploadBlobs("itwin-id", [])).status_code).to.equal(403);

    const rdHandler = new RealityDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getRealityDataWriteAccess").resolves(
      new Response(403, { error: { code: "Forbidden", message: "Denied" } }, null),
    );
    expect((await rdHandler.uploadBlobs("rd-id", [])).status_code).to.equal(403);

    sinon.restore();
    const failingHandler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadData: sinon.stub().rejects(new Error("Network down")),
    } as any);
    const failRes = await failingHandler.uploadBlobs("itwin-id", [
      { name: "a.bin", data: new Uint8Array(3) },
    ]);
    expect(failRes.status_code).to.equal(500);
    expect(failRes.error?.error.code).to.equal("UploadFailure");
  });
});

describe("DataHandler.downloadBlobs (browser & universal)", function () {
  afterEach(function () {
    sinon.restore();
  });

  it("downloads blobs via blobBody with prefix matching, filter, relative names, and O(1) progress", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").returns(
      makeBlobIterator([
        { name: "dir/keep.txt", size: 4 },
        { name: "dir/.thumbnail", size: 10 },
        { name: "dir_other/skip.txt", size: 4 },
      ]) as any,
    );
    sinon.stub(ContainerClient.prototype, "getBlobClient").callsFake((blobName: string) => ({
      download: async (_offset?: number, _count?: number, options?: any) => {
        options?.onProgress?.({ loadedBytes: 4 });
        return { blobBody: Promise.resolve(new Blob([`content:${blobName}`])) };
      },
    }) as any);

    const received: Array<{ name: string; text: string }> = [];
    const progressValues: number[] = [];
    handler.setProgressHook((percent) => {
      progressValues.push(percent);
      return true;
    });

    const res = await handler.downloadBlobs(
      "itwin-id",
      async (name, blob) => {
        received.push({ name, text: await blob.text() });
      },
      "dir",
      { filter: (name) => !name.endsWith(".thumbnail") },
    );

    expect(res.status_code).to.equal(200);
    expect(received).to.deep.equal([{ name: "keep.txt", text: "content:dir/keep.txt" }]);
    expect(progressValues).to.deep.equal([100]);
  });

  it("handles exact-file src and readableStreamBody fallback", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").returns(
      makeBlobIterator([{ name: "folder/file.txt", size: 5 }]) as any,
    );
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      download: async () => ({
        readableStreamBody: {
          async *[Symbol.asyncIterator]() {
            yield "he";
            yield new TextEncoder().encode("llo");
          },
        },
      }),
    } as any);

    const received: Array<{ name: string; text: string }> = [];
    const res = await handler.downloadBlobs(
      "itwin-id",
      async (name, blob) => {
        received.push({ name, text: await blob.text() });
      },
      "folder/file.txt",
    );

    expect(res.status_code).to.equal(200);
    expect(received).to.deep.equal([{ name: "file.txt", text: "hello" }]);
  });

  it("returns 499 DownloadInterrupted on external AbortSignal and progressHook cancellation", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());

    const preAborted = new AbortController();
    preAborted.abort();
    const listStub = sinon.stub(ContainerClient.prototype, "listBlobsFlat");
    const preRes = await handler.downloadBlobs("itwin-id", () => undefined, "", {
      abortSignal: preAborted.signal,
    });
    expect(preRes.status_code).to.equal(499);
    expect(preRes.error?.error.code).to.equal("DownloadInterrupted");
    expect(listStub.called).to.equal(false);

    listStub.returns(makeBlobIterator([{ name: "a.bin", size: 10 }]) as any);
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      download: async (_offset?: number, _count?: number, options?: any) => {
        options?.onProgress?.({ loadedBytes: 5 });
        return { blobBody: Promise.resolve(new Blob(["12345"])) };
      },
    } as any);
    handler.setProgressHook(() => false);
    const hookRes = await handler.downloadBlobs("itwin-id", () => undefined);
    expect(hookRes.status_code).to.equal(499);
    expect(hookRes.error?.error.code).to.equal("DownloadInterrupted");
  });

  it("coalesces SAS refresh on 403 in RealityDataHandler.downloadBlobs and handles failures", async function () {
    const handler = new RealityDataHandler(makeAuthClient());
    const getReadAccess = sinon.stub(RealityCaptureService.prototype, "getRealityDataReadAccess");
    getReadAccess.onFirstCall().resolves(makeAccessResponse("https://example.test/container?sas=old"));
    getReadAccess.onSecondCall().resolves(makeAccessResponse("https://example.test/container?sas=new"));

    sinon.stub(ContainerClient.prototype, "listBlobsFlat").returns(
      makeBlobIterator([
        { name: "a.bin", size: 3 },
        { name: "b.bin", size: 3 },
      ]) as any,
    );
    sinon.stub(ContainerClient.prototype, "getBlobClient").callsFake(function (
      this: ContainerClient,
      blobName: string,
    ) {
      const isOld = this.url.includes("sas=old");
      return {
        download: async () => {
          if (isOld) {
            const err: any = new Error("Forbidden");
            err.statusCode = 403;
            throw err;
          }
          return { blobBody: Promise.resolve(new Blob([blobName])) };
        },
      } as any;
    });

    const received: string[] = [];
    const res = await handler.downloadBlobs("rd-id", (name) => {
      received.push(name);
    });

    expect(res.status_code).to.equal(200);
    expect(getReadAccess.callCount).to.equal(2);
    expect(received.sort()).to.deep.equal(["a.bin", "b.bin"]);

    // Missing body error -> 500 DownloadFailure
    sinon.restore();
    const bucketHandler = new BucketDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").returns(
      makeBlobIterator([{ name: "empty-resp.bin", size: 1 }]) as any,
    );
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      download: async () => ({}),
    } as any);
    const missingBodyRes = await bucketHandler.downloadBlobs("itwin-id", () => undefined);
    expect(missingBodyRes.status_code).to.equal(500);
    expect(missingBodyRes.error?.error.code).to.equal("DownloadFailure");

    // Listing failure -> 500 DownloadFailure
    sinon.restore();
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(makeBucketResponse());
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").throws(new Error("List error"));
    const listFailRes = await bucketHandler.downloadBlobs("itwin-id", () => undefined);
    expect(listFailRes.status_code).to.equal(500);
    expect(listFailRes.error?.error.code).to.equal("DownloadFailure");

    // Access error propagation
    sinon.restore();
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(403, { error: { code: "Forbidden", message: "Denied" } }, null),
    );
    expect((await bucketHandler.downloadBlobs("itwin-id", () => undefined)).status_code).to.equal(403);

    const rdFailHandler = new RealityDataHandler(makeAuthClient());
    sinon.stub(RealityCaptureService.prototype, "getRealityDataReadAccess").resolves(
      new Response(403, { error: { code: "Forbidden", message: "Denied" } }, null),
    );
    expect((await rdFailHandler.downloadBlobs("rd-id", () => undefined)).status_code).to.equal(403);
  });

  it("retries listing on 403, keeps onBlob outside auth retry, and honors abort during final onBlob", async function () {
    const handler = new BucketDataHandler(makeAuthClient());
    const getBucket = sinon.stub(RealityCaptureService.prototype, "getBucket");
    getBucket.onFirstCall().resolves(makeBucketResponse("https://example.test/container?sas=old"));
    getBucket.onSecondCall().resolves(makeBucketResponse("https://example.test/container?sas=fresh"));

    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(function (
      this: ContainerClient,
    ) {
      if (this.url.includes("sas=old")) {
        return {
          async *[Symbol.asyncIterator]() {
            yield { name: "partial.bin", properties: { contentLength: 1 } };
            const err: any = new Error("Forbidden");
            err.statusCode = 403;
            throw err;
          },
        } as any;
      }
      return makeBlobIterator([{ name: "final.bin", size: 4 }]) as any;
    });

    const downloadSpy = sinon.stub().resolves({ blobBody: Promise.resolve(new Blob(["data"])) });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({ download: downloadSpy } as any);

    // 1. Consumer onBlob throws 403 -> must NOT refresh SAS or re-invoke onBlob
    let onBlobCalls = 0;
    const cbErrRes = await handler.downloadBlobs("itwin-id", async () => {
      onBlobCalls++;
      const err: any = new Error("Downstream 403");
      err.statusCode = 403;
      throw err;
    });
    expect(cbErrRes.status_code).to.equal(500);
    expect(getBucket.callCount).to.equal(2); // 1 initial + 1 listing refresh only
    expect(downloadSpy.callCount).to.equal(1);
    expect(onBlobCalls).to.equal(1);

    // 2. Abort fired while final onBlob is pending -> must return 499 even if onBlob resolves
    getBucket.resetHistory();
    getBucket.resolves(makeBucketResponse("https://example.test/container?sas=fresh"));
    const abortController = new AbortController();
    const abortRes = await handler.downloadBlobs(
      "itwin-id",
      async () => {
        abortController.abort();
      },
      "",
      { abortSignal: abortController.signal },
    );
    expect(abortRes.status_code).to.equal(499);
    expect(abortRes.error?.error.code).to.equal("DownloadInterrupted");
  });
});

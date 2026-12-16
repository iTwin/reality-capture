import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ContainerClient } from "@azure/storage-blob";
import { expect } from "chai";
import sinon from "sinon";
import type { AuthorizationClient } from "../../service/auth";
import { BucketDataHandler, RealityDataHandler } from "../../service/data_handler.node";
import { Response } from "../../service/response";
import { RealityCaptureService } from "../../service/service";

describe("BucketDataHandler uploads", function () {
  let tempRoot: string;

  beforeEach(function () {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reality-capture-"));
  });

  afterEach(function () {
    sinon.restore();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("does not upload a top-level symbolic link", async function () {
    const outsideFile = path.join(tempRoot, "outside.txt");
    const sourceLink = path.join(tempRoot, "source-link.txt");
    fs.writeFileSync(outsideFile, "outside");

    try {
      fs.symlinkSync(outsideFile, sourceLink, "file");
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "EPERM"
      ) {
        this.skip();
      }
      throw error;
    }

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    const getBlockBlobClient = sinon.stub(
      ContainerClient.prototype,
      "getBlockBlobClient",
    );

    const response = await handler.uploadData("itwin-id", sourceLink);

    expect(response.status_code).to.equal(200);
    expect(getBlockBlobClient.called).to.equal(false);
  });

  it("reports 100% progress instead of NaN when uploading a zero-byte file", async function () {
    const emptyFile = path.join(tempRoot, "empty.txt");
    fs.writeFileSync(emptyFile, "");

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    const reported: number[] = [];
    handler.setProgressHook((pct) => {
      reported.push(pct);
      return true;
    });
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: sinon.stub().callsFake(async (_filePath: string, opts: any) => {
        opts?.onProgress?.({ loadedBytes: 0 });
      }),
    } as any);

    const response = await handler.uploadData("itwin-id", emptyFile);

    expect(response.status_code).to.equal(200);
    expect(reported).to.deep.equal([100]);
  });

  it("streams files with uploadFile and reports progress across chunks", async function () {
    const dataFile = path.join(tempRoot, "payload.bin");
    fs.writeFileSync(dataFile, Buffer.alloc(10));

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    const reported: number[] = [];
    handler.setProgressHook((pct) => {
      reported.push(pct);
      return true;
    });
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    const uploadFileStub = sinon.stub().callsFake(async (filePath: string, opts: any) => {
      expect(filePath).to.equal(dataFile);
      expect(opts?.blobHTTPHeaders).to.deep.equal({
        blobContentType: "application/octet-stream",
      });
      opts?.onProgress?.({ loadedBytes: 5 });
      opts?.onProgress?.({ loadedBytes: 10 });
    });
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: uploadFileStub,
    } as any);

    const response = await handler.uploadData("itwin-id", dataFile);

    expect(response.status_code).to.equal(200);
    expect(uploadFileStub.calledOnce).to.equal(true);
    expect(reported).to.deep.equal([50, 100]);
  });

  it("reports 100% progress when uploading a zero-byte file without onProgress firing", async function () {
    const emptyFile = path.join(tempRoot, "empty.txt");
    fs.writeFileSync(emptyFile, "");

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    const reported: number[] = [];
    handler.setProgressHook((pct) => {
      reported.push(pct);
      return true;
    });
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: sinon.stub().resolves({}),
    } as any);

    const response = await handler.uploadData("itwin-id", emptyFile);

    expect(response.status_code).to.equal(200);
    expect(reported).to.deep.equal([100]);
  });

  it("uploads multiple files concurrently with bounded worker and block concurrency", async function () {
    for (let i = 0; i < 10; i++) {
      fs.writeFileSync(path.join(tempRoot, `file-${i}.bin`), Buffer.alloc(4));
    }

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );

    let inFlight = 0;
    let maxInFlight = 0;
    const seenBlockConcurrencies: number[] = [];
    const uploadFileStub = sinon.stub().callsFake(async (_filePath: string, opts: any) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      seenBlockConcurrencies.push(opts?.concurrency);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
    });
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: uploadFileStub,
    } as any);

    const response = await handler.uploadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(200);
    expect(uploadFileStub.callCount).to.equal(10);
    expect(maxInFlight).to.be.greaterThan(1);
    expect(maxInFlight).to.be.at.most(4);
    expect(seenBlockConcurrencies.every((c) => c === 8)).to.equal(true);
  });

  it("aborts in-flight uploads via abortSignal when progress hook cancels", async function () {
    for (let i = 0; i < 4; i++) {
      fs.writeFileSync(path.join(tempRoot, `file-${i}.bin`), Buffer.alloc(10));
    }

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    let hookCalls = 0;
    handler.setProgressHook(() => {
      hookCalls++;
      return false;
    });
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );

    const signals: AbortSignal[] = [];
    let callIndex = 0;
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: sinon.stub().callsFake(async (_filePath: string, opts: any) => {
        const idx = callIndex++;
        signals.push(opts.abortSignal);
        if (idx === 0) {
          opts?.onProgress?.({ loadedBytes: 5 });
        } else {
          await new Promise<void>((resolve, reject) => {
            if (opts.abortSignal.aborted) {
              reject(new Error("AbortError"));
              return;
            }
            opts.abortSignal.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
          });
        }
      }),
    } as any);

    const response = await handler.uploadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(499);
    expect(response.error!.error.code).to.equal("UploadInterrupted");
    expect(hookCalls).to.equal(1);
    expect(signals.length).to.be.greaterThan(0);
    expect(signals.every((s) => s.aborted)).to.equal(true);
  });

  it("tracks running progress accurately across retry byte resets", async function () {
    const dataFile = path.join(tempRoot, "retry.bin");
    fs.writeFileSync(dataFile, Buffer.alloc(10));

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    const reported: number[] = [];
    handler.setProgressHook((pct) => {
      reported.push(pct);
      return true;
    });
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: sinon.stub().callsFake(async (_filePath: string, opts: any) => {
        opts?.onProgress?.({ loadedBytes: 6 });
        opts?.onProgress?.({ loadedBytes: 2 }); // retry reset
        opts?.onProgress?.({ loadedBytes: 10 });
      }),
    } as any);

    const response = await handler.uploadData("itwin-id", dataFile);

    expect(response.status_code).to.equal(200);
    expect(reported).to.deep.equal([60, 20, 100]);
  });

  it("returns 400 InvalidSourcePath when source path does not exist", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    const getBlockBlobClient = sinon.stub(ContainerClient.prototype, "getBlockBlobClient");
    const missingPath = path.join(tempRoot, "does-not-exist");

    const response = await handler.uploadData("itwin-id", missingPath);

    expect(response.status_code).to.equal(400);
    expect(response.error!.error.code).to.equal("InvalidSourcePath");
    expect(getBlockBlobClient.called).to.equal(false);
  });

  it("returns 400 InvalidSourcePath when source path traverses a regular file (ENOTDIR)", async function () {
    const regularFile = path.join(tempRoot, "existing.txt");
    fs.writeFileSync(regularFile, "content");

    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    const getBlockBlobClient = sinon.stub(ContainerClient.prototype, "getBlockBlobClient");

    const response = await handler.uploadData("itwin-id", path.join(regularFile, "child"));

    expect(response.status_code).to.equal(400);
    expect(response.error!.error.code).to.equal("InvalidSourcePath");
    expect(getBlockBlobClient.called).to.equal(false);
  });
});

describe("RealityDataHandler uploads", function () {
  let tempRoot: string;
  let handler: RealityDataHandler;
  let updateRealityData: sinon.SinonStub;

  beforeEach(function () {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reality-capture-"));
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    handler = new RealityDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getRealityDataWriteAccess").resolves(
      new Response(200, null, {
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    updateRealityData = sinon.stub(RealityCaptureService.prototype, "updateRealityData");
  });

  afterEach(function () {
    sinon.restore();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("sets authoring to true before upload and back to false after", async function () {
    updateRealityData.resolves(new Response(200, null, {} as any));

    const response = await handler.uploadData("rd-id", tempRoot);

    expect(response.status_code).to.equal(200);
    expect(updateRealityData.callCount).to.equal(2);
    expect(updateRealityData.firstCall.args).to.deep.equal([{ authoring: true }, "rd-id"]);
    expect(updateRealityData.secondCall.args).to.deep.equal([{ authoring: false }, "rd-id"]);
  });

  it("returns the error if setting authoring fails", async function () {
    updateRealityData.resolves(new Response(403, { error: { code: "InsufficientPermissions", message: "Denied" } }, null));

    const response = await handler.uploadData("rd-id", tempRoot);

    expect(response.status_code).to.equal(403);
    expect(response.error!.error.code).to.equal("InsufficientPermissions");
    expect(updateRealityData.callCount).to.equal(1);
  });

  it("returns 400 InvalidSourcePath when source path does not exist", async function () {
    updateRealityData.resolves(new Response(200, null, {} as any));
    const getBlockBlobClient = sinon.stub(ContainerClient.prototype, "getBlockBlobClient");
    const missingPath = path.join(tempRoot, "does-not-exist");

    const response = await handler.uploadData("rd-id", missingPath);

    expect(response.status_code).to.equal(400);
    expect(response.error!.error.code).to.equal("InvalidSourcePath");
    expect(getBlockBlobClient.called).to.equal(false);
    expect(updateRealityData.callCount).to.equal(2);
  });

  it("preserves primary upload error when resetting authoring to false also fails", async function () {
    updateRealityData.onFirstCall().resolves(new Response(200, null, {} as any));
    updateRealityData.onSecondCall().resolves(
      new Response(422, { error: { code: "InvalidRequest", message: "Invalid request." } }, null),
    );
    const missingPath = path.join(tempRoot, "does-not-exist");

    const response = await handler.uploadData("rd-id", missingPath);

    expect(response.status_code).to.equal(400);
    expect(response.error!.error.code).to.equal("InvalidSourcePath");
    expect(updateRealityData.callCount).to.equal(2);
  });

  it("returns authoring reset error when upload succeeded", async function () {
    updateRealityData.onFirstCall().resolves(new Response(200, null, {} as any));
    updateRealityData.onSecondCall().resolves(
      new Response(422, { error: { code: "InvalidRequest", message: "Invalid request." } }, null),
    );

    const response = await handler.uploadData("rd-id", tempRoot);

    expect(response.status_code).to.equal(422);
    expect(response.error!.error.code).to.equal("InvalidRequest");
    expect(updateRealityData.callCount).to.equal(2);
  });

  it("preserves primary upload error when resetting authoring throws", async function () {
    updateRealityData.onFirstCall().resolves(new Response(200, null, {} as any));
    updateRealityData.onSecondCall().rejects(new Error("token refresh failed"));
    const missingPath = path.join(tempRoot, "does-not-exist");

    const response = await handler.uploadData("rd-id", missingPath);

    expect(response.status_code).to.equal(400);
    expect(response.error!.error.code).to.equal("InvalidSourcePath");
    expect(updateRealityData.callCount).to.equal(2);
  });

  it("propagates authoring reset exception when upload succeeded", async function () {
    updateRealityData.onFirstCall().resolves(new Response(200, null, {} as any));
    updateRealityData.onSecondCall().rejects(new Error("token refresh failed"));

    let caught: unknown;
    try {
      await handler.uploadData("rd-id", tempRoot);
    } catch (err) {
      caught = err;
    }

    expect(caught).to.be.instanceOf(Error);
    expect((caught as Error).message).to.equal("token refresh failed");
    expect(updateRealityData.callCount).to.equal(2);
  });
});

describe("BucketDataHandler downloads", function () {
  let tempRoot: string;
  let handler: BucketDataHandler;

  beforeEach(function () {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reality-capture-"));
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
  });

  afterEach(function () {
    sinon.restore();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function stubBlobs(blobNames: string[]) {
    const listBlobsFlat = sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        for (const name of blobNames) {
          yield { name, properties: { contentLength: 4 } } as any;
        }
      }
      return gen() as any;
    });
    const getBlobClient = sinon.stub(ContainerClient.prototype, "getBlobClient").callsFake((blobName: string) => ({
      downloadToFile: sinon.stub().callsFake(async (filePath: string, _offset: number, _count: undefined, opts: any) => {
        expect(opts?.maxRetryRequests).to.equal(10);
        const content = `data:${blobName}`;
        fs.writeFileSync(filePath, content);
        opts?.onProgress?.({ loadedBytes: 4 });
      }),
    }) as any);
    return { listBlobsFlat, getBlobClient };
  }

  it("passes server-side prefix and enforces folder boundary on download", async function () {
    const { listBlobsFlat, getBlobClient } = stubBlobs(["dir/a.txt", "dir/sub/b.txt", "dir2/c.txt"]);

    const response = await handler.downloadData("itwin-id", tempRoot, "dir");

    expect(response.status_code).to.equal(200);
    expect(listBlobsFlat.calledOnceWithExactly({ prefix: "dir" })).to.equal(true);
    expect(getBlobClient.callCount).to.equal(2);
    expect(fs.existsSync(path.join(tempRoot, "a.txt"))).to.equal(true);
    expect(fs.existsSync(path.join(tempRoot, "sub", "b.txt"))).to.equal(true);
    expect(fs.existsSync(path.join(tempRoot, "c.txt"))).to.equal(false);
    expect(fs.existsSync(path.join(tempRoot, "2", "c.txt"))).to.equal(false);
  });

  it("matches only exact file and does not match sibling prefixes", async function () {
    const { listBlobsFlat, getBlobClient } = stubBlobs(["dir/file.txt", "dir/file.txt.bak"]);

    const response = await handler.downloadData("itwin-id", tempRoot, "dir/file.txt");

    expect(response.status_code).to.equal(200);
    expect(listBlobsFlat.calledOnceWithExactly({ prefix: "dir/file.txt" })).to.equal(true);
    expect(getBlobClient.callCount).to.equal(1);
    expect(fs.existsSync(path.join(tempRoot, "file.txt"))).to.equal(true);
    expect(fs.existsSync(path.join(tempRoot, ".bak"))).to.equal(false);
  });

  it("handles trailing slash prefix and empty prefix properly", async function () {
    const { listBlobsFlat, getBlobClient } = stubBlobs(["dir", "dir/a.txt", "dir2/b.txt"]);

    const response = await handler.downloadData("itwin-id", tempRoot, "dir/");

    expect(response.status_code).to.equal(200);
    expect(listBlobsFlat.calledOnceWithExactly({ prefix: "dir/" })).to.equal(true);
    expect(getBlobClient.callCount).to.equal(1);
    expect(fs.existsSync(path.join(tempRoot, "a.txt"))).to.equal(true);
    expect(fs.existsSync(path.join(tempRoot, "dir"))).to.equal(false);

    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "reality-capture-root-"));
    try {
      sinon.restore();
      sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
        new Response(200, null, {
          bucket: { iTwinId: "itwin-id" },
          _links: {
            containerUrl: { href: "https://example.test/container?sas=token" },
          },
        }),
      );
      const { listBlobsFlat: rootListBlobsFlat } = stubBlobs(["root.txt", "dir/a.txt", "dir2/b.txt"]);
      const rootResponse = await handler.downloadData("itwin-id", rootDir, "");
      expect(rootResponse.status_code).to.equal(200);
      expect(rootListBlobsFlat.calledOnceWithExactly(undefined)).to.equal(true);
      expect(fs.existsSync(path.join(rootDir, "root.txt"))).to.equal(true);
      expect(fs.existsSync(path.join(rootDir, "dir", "a.txt"))).to.equal(true);
      expect(fs.existsSync(path.join(rootDir, "dir2", "b.txt"))).to.equal(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects path traversal blob names on download", async function () {
    const nestedDst = path.join(tempRoot, "nested");
    fs.mkdirSync(nestedDst);

    for (const maliciousName of ["../escape.txt", "sub/../../escape.txt", "..\\escape.txt"]) {
      sinon.restore();
      sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
        new Response(200, null, {
          bucket: { iTwinId: "itwin-id" },
          _links: {
            containerUrl: { href: "https://example.test/container?sas=token" },
          },
        }),
      );
      const { getBlobClient } = stubBlobs([maliciousName]);

      const response = await handler.downloadData("itwin-id", nestedDst);

      expect(response.status_code).to.equal(500);
      expect(response.error!.error.code).to.equal("DownloadFailure");
      expect(getBlobClient.called).to.equal(false);
      expect(fs.existsSync(path.join(tempRoot, "escape.txt"))).to.equal(false);
    }
  });

  it("allows filenames starting with double dots inside destination", async function () {
    stubBlobs(["..hidden.txt"]);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(200);
    expect(fs.existsSync(path.join(tempRoot, "..hidden.txt"))).to.equal(true);
  });

  it("creates non-existent destination directories during download", async function () {
    stubBlobs(["nested/file.txt"]);
    const newDst = path.join(tempRoot, "not-created-yet", "sub");

    const response = await handler.downloadData("itwin-id", newDst);

    expect(response.status_code).to.equal(200);
    expect(fs.existsSync(path.join(newDst, "nested", "file.txt"))).to.equal(true);
  });

  it("rejects downloads through an existing symlink or junction inside destination", async function () {
    const outsideDir = path.join(tempRoot, "outside");
    const nestedDst = path.join(tempRoot, "nested");
    fs.mkdirSync(outsideDir);
    fs.mkdirSync(nestedDst);
    const outsideFile = path.join(outsideDir, "target.txt");
    fs.writeFileSync(outsideFile, "original");
    const linkDir = path.join(nestedDst, "sub");
    fs.symlinkSync(outsideDir, linkDir, process.platform === "win32" ? "junction" : "dir");

    const { getBlobClient } = stubBlobs(["sub/target.txt"]);

    const response = await handler.downloadData("itwin-id", nestedDst);

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("DownloadFailure");
    expect(getBlobClient.called).to.equal(false);
    expect(fs.readFileSync(outsideFile, "utf8")).to.equal("original");
  });

  it("rejects downloads when distinct blob names collide after path normalization", async function () {
    const { getBlobClient } = stubBlobs(["a\\b.txt", "a/b.txt"]);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("DownloadFailure");
    expect(getBlobClient.called).to.equal(false);
  });

  it("rejects downloads when blob names collide only by case on darwin", async function () {
    sinon.stub(process, "platform").value("darwin");
    const { getBlobClient } = stubBlobs(["File.txt", "file.txt"]);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("DownloadFailure");
    expect(getBlobClient.called).to.equal(false);
  });

  it("reports 100% progress when downloading a zero-byte blob without onProgress firing", async function () {
    const reported: number[] = [];
    handler.setProgressHook((pct) => {
      reported.push(pct);
      return true;
    });
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "empty.txt", properties: { contentLength: 0 } } as any;
      }
      return gen() as any;
    });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      downloadToFile: sinon.stub().callsFake(async (filePath: string) => {
        fs.writeFileSync(filePath, "");
      }),
    } as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(200);
    expect(reported).to.deep.equal([100]);
    expect(fs.existsSync(path.join(tempRoot, "empty.txt"))).to.equal(true);
  });

  it("removes partial file when downloadToFile fails", async function () {
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "partial.bin", properties: { contentLength: 100 } } as any;
      }
      return gen() as any;
    });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      downloadToFile: sinon.stub().callsFake(async (filePath: string) => {
        fs.writeFileSync(filePath, "partial-data");
        throw new Error("connection reset");
      }),
    } as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("DownloadFailure");
    expect(fs.existsSync(path.join(tempRoot, "partial.bin"))).to.equal(false);
    expect(fs.readdirSync(tempRoot)).to.deep.equal([]);
  });

  it("preserves existing destination file when downloadToFile fails", async function () {
    const existingPath = path.join(tempRoot, "existing.bin");
    fs.writeFileSync(existingPath, "original-content");

    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "existing.bin", properties: { contentLength: 100 } } as any;
      }
      return gen() as any;
    });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      downloadToFile: sinon.stub().callsFake(async (filePath: string) => {
        expect(filePath).to.not.equal(existingPath);
        fs.writeFileSync(filePath, "partial-data");
        throw new Error("403 Forbidden");
      }),
    } as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("DownloadFailure");
    expect(fs.readFileSync(existingPath, "utf8")).to.equal("original-content");
    expect(fs.readdirSync(tempRoot)).to.deep.equal(["existing.bin"]);
  });

  it("removes partial file when download is interrupted by progress hook without throwing in onProgress", async function () {
    handler.setProgressHook(() => false);
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "interrupted.bin", properties: { contentLength: 100 } } as any;
      }
      return gen() as any;
    });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      downloadToFile: sinon.stub().callsFake(async (filePath: string, _offset: number, _count: undefined, opts: any) => {
        fs.writeFileSync(filePath, "partial-data");
        expect(() => opts?.onProgress?.({ loadedBytes: 50 })).to.not.throw();
        expect(opts.abortSignal.aborted).to.equal(true);
      }),
    } as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(499);
    expect(response.error!.error.code).to.equal("DownloadInterrupted");
    expect(fs.existsSync(path.join(tempRoot, "interrupted.bin"))).to.equal(false);
    expect(fs.readdirSync(tempRoot)).to.deep.equal([]);
  });

  it("returns 499 when 0-byte download fallback is interrupted by progress hook", async function () {
    handler.setProgressHook(() => false);
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "empty.bin", properties: { contentLength: 0 } } as any;
      }
      return gen() as any;
    });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      downloadToFile: sinon.stub().callsFake(async (filePath: string) => {
        fs.writeFileSync(filePath, "");
      }),
    } as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(499);
    expect(response.error!.error.code).to.equal("DownloadInterrupted");
    expect(fs.readdirSync(tempRoot)).to.deep.equal([]);
  });

  it("downloads multiple blobs concurrently with bounded concurrency", async function () {
    const blobNames = Array.from({ length: 10 }, (_, i) => `blob-${i}.txt`);
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        for (const name of blobNames) {
          yield { name, properties: { contentLength: 4 } } as any;
        }
      }
      return gen() as any;
    });

    let inFlight = 0;
    let maxInFlight = 0;
    sinon.stub(ContainerClient.prototype, "getBlobClient").callsFake((blobName: string) => ({
      downloadToFile: sinon.stub().callsFake(async (filePath: string) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        fs.writeFileSync(filePath, `data:${blobName}`);
        inFlight--;
      }),
    }) as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(200);
    expect(maxInFlight).to.be.greaterThan(1);
    expect(maxInFlight).to.be.at.most(4);
    for (const name of blobNames) {
      expect(fs.existsSync(path.join(tempRoot, name))).to.equal(true);
    }
  });

  it("stops scheduling remaining downloads after a worker failure", async function () {
    const blobNames = Array.from({ length: 10 }, (_, i) => `blob-${i}.txt`);
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        for (const name of blobNames) {
          yield { name, properties: { contentLength: 4 } } as any;
        }
      }
      return gen() as any;
    });

    let started = 0;
    sinon.stub(ContainerClient.prototype, "getBlobClient").callsFake(() => ({
      downloadToFile: sinon.stub().callsFake(async () => {
        const index = started++;
        if (index === 0) {
          throw new Error("boom");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }),
    }) as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("DownloadFailure");
    expect(started).to.be.at.most(4);
  });

  it("aborts sibling in-flight downloads via abortSignal on cancellation or error", async function () {
    const blobNames = ["a.txt", "b.txt", "c.txt"];
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        for (const name of blobNames) {
          yield { name, properties: { contentLength: 10 } } as any;
        }
      }
      return gen() as any;
    });

    let hookCalls = 0;
    handler.setProgressHook(() => {
      hookCalls++;
      return false;
    });

    const signals: AbortSignal[] = [];
    let idx = 0;
    sinon.stub(ContainerClient.prototype, "getBlobClient").callsFake(() => ({
      downloadToFile: sinon.stub().callsFake(async (filePath: string, _offset: number, _count: undefined, opts: any) => {
        const myIdx = idx++;
        signals.push(opts.abortSignal);
        fs.writeFileSync(filePath, "partial");
        if (myIdx === 0) {
          opts?.onProgress?.({ loadedBytes: 5 });
        } else {
          await new Promise<void>((resolve, reject) => {
            if (opts.abortSignal.aborted) {
              reject(new Error("AbortError"));
              return;
            }
            opts.abortSignal.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
          });
        }
      }),
    }) as any);

    const response = await handler.downloadData("itwin-id", tempRoot);

    expect(response.status_code).to.equal(499);
    expect(response.error!.error.code).to.equal("DownloadInterrupted");
    expect(hookCalls).to.equal(1);
    expect(signals.every((s) => s.aborted)).to.equal(true);
    for (const name of blobNames) {
      expect(fs.existsSync(path.join(tempRoot, name))).to.equal(false);
    }
  });
});

describe("DataHandler listData", function () {
  afterEach(function () {
    sinon.restore();
  });

  it("returns 500 ListFailure when Azure listing fails for BucketDataHandler", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        throw new Error("storage unavailable");
        yield;
      }
      return gen() as any;
    });

    const response = await handler.listData("itwin-id");

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("ListFailure");
    expect(response.value).to.equal(null);
  });

  it("returns 500 ListFailure when Azure listing fails for RealityDataHandler", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new RealityDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getRealityDataReadAccess").resolves(
      new Response(200, null, {
        _links: {
          containerUrl: { href: "https://example.test/container?sas=token" },
        },
      }),
    );
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").throws(new Error("network failure"));

    const response = await handler.listData("rd-id");

    expect(response.status_code).to.equal(500);
    expect(response.error!.error.code).to.equal("ListFailure");
    expect(response.value).to.equal(null);
  });

  it("lists blobs successfully for BucketDataHandler and RealityDataHandler", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const bucketHandler = new BucketDataHandler(authorizationClient);
    const rdHandler = new RealityDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    sinon.stub(RealityCaptureService.prototype, "getRealityDataReadAccess").resolves(
      new Response(200, null, {
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "a.txt" } as any;
        yield { name: "dir/b.txt" } as any;
      }
      return gen() as any;
    });

    const bucketRes = await bucketHandler.listData("itwin-id");
    expect(bucketRes.status_code).to.equal(200);
    expect(bucketRes.value).to.deep.equal(["a.txt", "dir/b.txt"]);

    const rdRes = await rdHandler.listData("rd-id");
    expect(rdRes.status_code).to.equal(200);
    expect(rdRes.value).to.deep.equal(["a.txt", "dir/b.txt"]);
  });

  it("propagates container access errors in listData", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const bucketHandler = new BucketDataHandler(authorizationClient);
    const rdHandler = new RealityDataHandler(authorizationClient);
    const denied = { error: { code: "Forbidden", message: "Denied" } };
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(new Response(403, denied, null));
    sinon.stub(RealityCaptureService.prototype, "getRealityDataReadAccess").resolves(new Response(403, denied, null));

    const bucketRes = await bucketHandler.listData("itwin-id");
    expect(bucketRes.status_code).to.equal(403);

    const rdRes = await rdHandler.listData("rd-id");
    expect(rdRes.status_code).to.equal(403);
  });
});

describe("DataHandler deleteData and access error propagation", function () {
  let tempRoot: string;

  beforeEach(function () {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reality-capture-"));
  });

  afterEach(function () {
    sinon.restore();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("deletes blobs and returns 204 when all deletions succeed", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const bucketHandler = new BucketDataHandler(authorizationClient);
    const rdHandler = new RealityDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    sinon.stub(RealityCaptureService.prototype, "getRealityDataWriteAccess").resolves(
      new Response(200, null, {
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    const deleteBlob = sinon.stub(ContainerClient.prototype, "deleteBlob").resolves({} as any);

    const bucketRes = await bucketHandler.deleteData("itwin-id", ["a.txt", "b.txt"]);
    expect(bucketRes.status_code).to.equal(204);
    expect(deleteBlob.callCount).to.equal(2);

    const rdRes = await rdHandler.deleteData("rd-id", ["c.txt"]);
    expect(rdRes.status_code).to.equal(204);
    expect(deleteBlob.callCount).to.equal(3);
  });

  it("returns 400 DeletionFailed with failed targets when some deletions fail", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const handler = new BucketDataHandler(authorizationClient);
    sinon.stub(RealityCaptureService.prototype, "getBucket").resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    const deleteBlob = sinon.stub(ContainerClient.prototype, "deleteBlob");
    deleteBlob.withArgs("ok.txt").resolves({} as any);
    deleteBlob.withArgs("missing.txt").rejects(new Error("BlobNotFound"));

    const res = await handler.deleteData("itwin-id", ["ok.txt", "missing.txt"]);

    expect(res.status_code).to.equal(400);
    expect(res.error!.error.code).to.equal("DeletionFailed");
    expect(res.error!.error.details).to.have.lengthOf(1);
    expect(res.error!.error.details![0].target).to.equal("missing.txt");
  });

  it("downloads via RealityDataHandler with progress hook and handles upload/access errors", async function () {
    const authorizationClient = {
      getAccessToken: sinon.stub().resolves("token"),
    } as AuthorizationClient;
    const rdHandler = new RealityDataHandler(authorizationClient);
    const bucketHandler = new BucketDataHandler(authorizationClient);
    const reported: number[] = [];
    rdHandler.setProgressHook((pct) => {
      reported.push(pct);
      return true;
    });

    sinon.stub(RealityCaptureService.prototype, "getRealityDataReadAccess").resolves(
      new Response(200, null, {
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    sinon.stub(ContainerClient.prototype, "listBlobsFlat").callsFake(() => {
      async function* gen() {
        yield { name: "file.txt", properties: { contentLength: 4 } } as any;
      }
      return gen() as any;
    });
    sinon.stub(ContainerClient.prototype, "getBlobClient").returns({
      downloadToFile: sinon.stub().callsFake(async (filePath: string, _offset: number, _count: undefined, opts: any) => {
        fs.writeFileSync(filePath, "data");
        opts?.onProgress?.({ loadedBytes: 4 });
      }),
    } as any);

    const dlRes = await rdHandler.downloadData("rd-id", tempRoot);
    expect(dlRes.status_code).to.equal(200);
    expect(reported).to.deep.equal([100]);

    // Upload failure returns 500 UploadFailure
    const dataFile = path.join(tempRoot, "upload.bin");
    fs.writeFileSync(dataFile, "hello");
    const getBucket = sinon.stub(RealityCaptureService.prototype, "getBucket");
    getBucket.onFirstCall().resolves(
      new Response(200, null, {
        bucket: { iTwinId: "itwin-id" },
        _links: { containerUrl: { href: "https://example.test/container?sas=token" } },
      }),
    );
    sinon.stub(ContainerClient.prototype, "getBlockBlobClient").returns({
      uploadFile: sinon.stub().rejects(new Error("upload boom")),
    } as any);

    const upFail = await bucketHandler.uploadData("itwin-id", dataFile);
    expect(upFail.status_code).to.equal(500);
    expect(upFail.error!.error.code).to.equal("UploadFailure");

    // Propagate access errors across BucketDataHandler & RealityDataHandler
    const denied = { error: { code: "Forbidden", message: "Denied" } };
    getBucket.resolves(new Response(403, denied, null));
    sinon.stub(RealityCaptureService.prototype, "getRealityDataWriteAccess").resolves(new Response(403, denied, null));
    (RealityCaptureService.prototype.getRealityDataReadAccess as sinon.SinonStub).resolves(new Response(403, denied, null));

    expect((await bucketHandler.uploadData("itwin-id", dataFile)).status_code).to.equal(403);
    expect((await bucketHandler.downloadData("itwin-id", tempRoot)).status_code).to.equal(403);
    expect((await bucketHandler.deleteData("itwin-id", ["a.txt"])).status_code).to.equal(403);
    expect((await rdHandler.uploadData("rd-id", dataFile)).status_code).to.equal(403);
    expect((await rdHandler.downloadData("rd-id", tempRoot)).status_code).to.equal(403);
    expect((await rdHandler.deleteData("rd-id", ["a.txt"])).status_code).to.equal(403);
  });
});

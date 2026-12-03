import { expect } from "chai";
import { z } from "zod";
import {
  JobType,
  Service,
  getAppropriateService,
  JobState,
  JobCreateSchema,
  ExecutionSchema,
  ProgressSchema,
  ProgressResponseSchema,
  MessageSchema,
  MessagesSchema,
  MessagesResponseSchema,
  NextLinkSchema,
  JobResponseSchema,
} from "../../service/job";
import { ImportPCOutputsCreate } from "../../specifications/import_point_cloud"; // TODO : mock?
import { MeshOptimizationFormat, MeshOptimizationOptionsSchema } from "../../specifications/mesh_optimization";

describe("getAppropriateService", () => {
  it("should return Service.MODELING for PRODUCTION", () => {
    expect(getAppropriateService(JobType.PRODUCTION)).to.equal(
      Service.MODELING,
    );
  });

  it("should return Service.ANALYSIS for OBJECTS_2D", () => {
    expect(getAppropriateService(JobType.OBJECTS_2D)).to.equal(
      Service.ANALYSIS,
    );
  });

  it("should return Service.ANALYSIS for Clearance jobs", () => {
    expect(getAppropriateService(JobType.CLEARANCE_CHECKER)).to.equal(
      Service.ANALYSIS,
    );
    expect(getAppropriateService(JobType.CLEARANCE_FOOTPRINT)).to.equal(
      Service.ANALYSIS,
    );
  });

  it("should return Service.CONVERSION for POINT_CLOUD_CONVERSION", () => {
    expect(getAppropriateService(JobType.POINT_CLOUD_CONVERSION)).to.equal(
      Service.CONVERSION,
    );
  });

  it("should return Service.CONVERSION for MESH_OPTIMIZATION", () => {
    expect(getAppropriateService(JobType.MESH_OPTIMIZATION)).to.equal(Service.CONVERSION);
  });
});

describe("JobState Enum", () => {
  it("should contain ACTIVE value", () => {
    expect(JobState.ACTIVE).to.equal("Active");
  });
});

describe("JobCreateSchema", () => {
  it("rejects unsupported mesh optimization output formats", () => {
    for (const format of ["3DTiles_1.0", "3DTiles_2.0", "I3S_1.8"]) {
      expect(MeshOptimizationOptionsSchema.safeParse({ outputFormat: format }).success).to.equal(false);
    }
  });

  it("preserves mesh optimization options and accepts null options", () => {
    const data = {
      type: JobType.MESH_OPTIMIZATION,
      iTwinId: "itwin",
      specifications: {
        inputs: { meshes: ["mesh-id"] },
        options: { outputFormat: MeshOptimizationFormat.THREE_D_TILES_1_1, outputCrs: "EPSG:4978" },
      },
    };
    expect(JobCreateSchema.parse(data)).to.deep.equal(data);
    const noOptions = { ...data, specifications: { inputs: { meshes: ["mesh-id"] }, options: null } };
    expect(JobCreateSchema.parse(noOptions)).to.deep.equal(noOptions);
  });

  it("rejects mesh sampling formats for a mesh optimization job", () => {
    const data = {
      type: JobType.MESH_OPTIMIZATION,
      iTwinId: "itwin",
      specifications: { inputs: { meshes: ["mesh-id"] }, options: { outputFormat: "3DTilesGLBC" } },
    };
    expect(() => JobCreateSchema.parse(data)).to.throw(z.ZodError);
  });

  it("should validate a correct job create schema", () => {
    const data = {
      name: "JobName",
      type: JobType.PRODUCTION,
      specifications: {
        inputs: { scene: "scene" },
        outputs: [ImportPCOutputsCreate.SCAN_COLLECTION],
      },
      iTwinId: "itwin123",
    };
    expect(() => JobCreateSchema.parse(data)).to.not.throw();
  });

  it("should fail if type is missing", () => {
    const data = {
      name: "JobName",
      specifications: {
        inputs: { scene: "scene" },
        outputs: [ImportPCOutputsCreate.SCAN_COLLECTION],
      },
      iTwinId: "itwin123",
    };
    expect(() => JobCreateSchema.parse(data)).to.throw(z.ZodError);
  });

  it("should fail if iTwinId is missing", () => {
    const data = {
      name: "JobName",
      type: JobType.PRODUCTION,
      specifications: {
        inputs: { scene: "scene" },
        outputs: [ImportPCOutputsCreate.SCAN_COLLECTION],
      },
    };
    expect(() => JobCreateSchema.parse(data)).to.throw(z.ZodError);
  });

  it("should fail if name is too short", () => {
    const data = {
      name: "ab",
      type: JobType.PRODUCTION,
      specifications: {
        inputs: { scene: "scene" },
        outputs: [ImportPCOutputsCreate.SCAN_COLLECTION],
      },
      iTwinId: "itwin123",
    };
    expect(() => JobCreateSchema.parse(data)).to.throw(z.ZodError);
  });
});

describe("ExecutionSchema", () => {
  it("should validate correct execution info", () => {
    const data = {
      createdDateTime: new Date().toISOString(),
      startedDateTime: new Date().toISOString(),
      endedDateTime: new Date().toISOString(),
      processingUnits: 9,
    };
    expect(() => ExecutionSchema.parse(data)).to.not.throw();
  });

  it("should allow missing startedDateTime and endedDateTime", () => {
    const data = {
      createdDateTime: new Date().toISOString(),
      processingUnits: 4,
    };
    expect(() => ExecutionSchema.parse(data)).to.not.throw();
  });

  it("should allow nullable processingUnits", () => {
    const data = {
      createdDateTime: new Date().toISOString(),
      processingUnits: null,
    };
    expect(() => ExecutionSchema.parse(data)).to.not.throw();
  });

  it("should fail if createdDateTime is missing", () => {
    const data = {
      processingUnits: 3,
    };
    expect(() => ExecutionSchema.parse(data)).to.throw(z.ZodError);
  });
});

describe("JobResponseSchema", () => {
  it("validates a mesh optimization response, including nullable options", () => {
    const job = {
      id: "job1", type: JobType.MESH_OPTIMIZATION, itwinId: "itwin", state: JobState.QUEUED,
      executionInfo: { createdDateTime: new Date().toISOString() }, userId: "user",
      specifications: { inputs: { meshes: ["mesh-id"] }, output: "output-id",
        options: { outputFormat: null, outputCrs: null } },
    };
    expect(JobResponseSchema.parse({ job }).job.specifications).to.deep.equal(job.specifications);
    expect(() => JobResponseSchema.parse({ job: { ...job, specifications: { inputs: { meshes: [] } } } }))
      .to.throw(z.ZodError);
  });
  it("should validate correct job response", () => {
    const data = {
      job: {
        id: "job1",
        name: "MyJob",
        itwinId: "itwin123",
        state: JobState.QUEUED,
        executionInfo: {
          createdDateTime: new Date(),
          startedDateTime: new Date(),
          endedDateTime: new Date(),
          processingUnits: 5
        },
        userId: "user42",
        type: JobType.IMPORT_POINT_CLOUD,
        specifications: {
          inputs: { scene: "scene" },
          outputs: { scanCollection: "outputId" }
        }
      }
    };
    expect(() => JobResponseSchema.parse(data)).to.not.throw();
  });
});

describe("ProgressSchema", () => {
  it("should validate correct progress info", () => {
    const data = {
      state: JobState.ACTIVE,
      percentage: 55,
    };
    expect(() => ProgressSchema.parse(data)).to.not.throw();
  });

  it("should fail if percentage is out of range", () => {
    const data = {
      state: JobState.ACTIVE,
      percentage: 120,
    };
    expect(() => ProgressSchema.parse(data)).to.throw(z.ZodError);
  });
});

describe("ProgressResponseSchema", () => {
  it("should validate correct progress response", () => {
    const data = {
      progress: {
        state: JobState.SUCCESS,
        percentage: 100,
      },
    };
    expect(() => ProgressResponseSchema.parse(data)).to.not.throw();
  });

  it("should fail if progress is missing", () => {
    expect(() => ProgressResponseSchema.parse({})).to.throw(z.ZodError);
  });
});

describe("MessageSchema", () => {
  it("should validate correct message", () => {
    const msg = {
      code: "ERR1",
      title: "Error title",
      message: "Error message",
      params: ["param1", "param2"],
    };
    expect(() => MessageSchema.parse(msg)).to.not.throw();
  });

  it("should fail if params is missing", () => {
    const msg = {
      code: "ERR1",
      title: "Error title",
      message: "Error message",
    };
    expect(() => MessageSchema.parse(msg)).to.throw(z.ZodError);
  });
});

describe("MessagesSchema", () => {
  it("should validate correct messages", () => {
    const data = {
      errors: [
        {
          code: "E1",
          title: "t1",
          message: "m1",
          params: [],
        },
      ],
      warnings: [
        {
          code: "W1",
          title: "t2",
          message: "m2",
          params: ["p"],
        },
      ],
    };
    expect(() => MessagesSchema.parse(data)).to.not.throw();
  });

  it("should fail if errors field is missing", () => {
    const data = {
      warnings: [],
    };
    expect(() => MessagesSchema.parse(data)).to.throw(z.ZodError);
  });
});

describe("MessagesResponseSchema", () => {
  it("should validate correct messages response", () => {
    const data = {
      messages: {
        errors: [{ code: "E1", title: "t1", message: "m1", params: [] }],
        warnings: [],
      },
    };
    expect(() => MessagesResponseSchema.parse(data)).to.not.throw();
  });

  it("should fail if messages field is missing", () => {
    expect(() => MessagesResponseSchema.parse({})).to.throw(z.ZodError);
  });
});

describe("NextLinkSchema", () => {
  it("should validate correct next link", () => {
    const data = {
      next: {
        href: "https://api.bentley.com/reality-modeling/jobs?$filter=iTwinId%20eq%202c8e4988-eb9b-4e5f-a903-8c7c18f3030a&$top=2&continuationToken=MTRmZDkwOGYtNWEzOS00YzY3LWFmMGYtMGMxMWQxYWNkMDhl",
      },
    };
    expect(() => NextLinkSchema.parse(data)).to.not.throw();
  });

  it("should fail if empty", () => {
    expect(() => NextLinkSchema.parse({})).to.throw(z.ZodError);
  });
});

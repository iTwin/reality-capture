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

  it("routes TrainingS2D to Analysis", () => {
    expect(getAppropriateService(JobType.TRAINING_S2D)).to.equal(Service.ANALYSIS);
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
  const specificationsByType: Record<JobType, unknown> = {
    [JobType.CALIBRATION]: { inputs: { scene: "scene" }, outputs: ["scene"] },
    [JobType.CHANGE_DETECTION]: {
      inputs: { model3DA: "a", model3DB: "b" }, outputs: ["segmentation3DA"],
    },
    [JobType.CLEARANCE_CHECKER]: {
      inputs: { model3D: "model", footprints: "footprints" }, outputs: ["clearance"],
    },
    [JobType.CLEARANCE_FOOTPRINT]: {
      inputs: { segmentation3D: "segmentation", objects3D: "objects" }, outputs: ["footprints"],
    },
    [JobType.CONSTRAINTS]: { inputs: { modelingReference: "reference" }, outputs: ["addedConstraintsInfo"] },
    [JobType.EVAL_O2D]: { inputs: { reference: "ref", prediction: "pred" }, outputs: ["objects2D"] },
    [JobType.EVAL_O3D]: { inputs: { reference: "ref", prediction: "pred" }, outputs: ["objects3D"] },
    [JobType.EVAL_S2D]: { inputs: { reference: "ref", prediction: "pred" }, outputs: ["segmentation2D"] },
    [JobType.EVAL_S3D]: { inputs: { reference: "ref", prediction: "pred" }, outputs: ["segmentation3D"] },
    [JobType.EVAL_SORTHO]: { inputs: { reference: "ref", prediction: "pred" }, outputs: ["segmentation2D"] },
    [JobType.FILL_IMAGE_PROPERTIES]: { inputs: { imageCollections: ["images"] }, outputs: ["scene"] },
    [JobType.GAUSSIAN_SPLATS]: { inputs: { scene: "scene" }, outputs: ["splats"] },
    [JobType.IMPORT_POINT_CLOUD]: { inputs: { scene: "scene" }, outputs: ["scanCollection"] },
    [JobType.OBJECTS_2D]: { inputs: { photos: "photos" }, outputs: ["objects2D"] },
    [JobType.PRODUCTION]: {
      inputs: { scene: "scene", modelingReference: "reference" }, outputs: { exports: [{ format: "LAS" }] },
    },
    [JobType.RECONSTRUCTION]: { inputs: { scene: "scene" }, outputs: { exports: [{ format: "LAS" }] } },
    [JobType.SEGMENTATION_2D]: { inputs: { photos: "photos" }, outputs: ["segmentation2D"] },
    [JobType.SEGMENTATION_3D]: { inputs: { model3D: "model" }, outputs: ["segmentation3D"] },
    [JobType.SEGMENTATION_ORTHOPHOTO]: {
      inputs: { orthophoto: "ortho", orthophotoSegmentationDetector: "detector" }, outputs: ["segmentation2D"],
    },
    [JobType.TILING]: { inputs: { scene: "scene" }, outputs: ["modelingReference"] },
    [JobType.TRAINING_O2D]: {
      inputs: { objects2Ds: ["objects"], detectorName: "detector" }, outputs: ["detector"],
    },
    [JobType.TRAINING_S2D]: {
      inputs: { segmentations2D: ["segmentation"], detectorName: "detector" }, outputs: ["detector"],
    },
    [JobType.TRAINING_S3D]: {
      inputs: { segmentations3D: ["segmentation"], detectorName: "detector" }, outputs: ["detector"],
    },
    [JobType.TOUCH_UP_IMPORT]: {
      inputs: { modelingReference: "reference", touchUpData: "data" }, outputs: ["importInfo"],
    },
    [JobType.TOUCH_UP_EXPORT]: { inputs: { modelingReference: "reference" }, outputs: ["touchUpData"] },
    [JobType.WATER_CONSTRAINTS]: {
      inputs: { modelingReference: "reference", scene: "scene" }, outputs: ["constraints"],
    },
    [JobType.POINT_CLOUD_CONVERSION]: { inputs: { pointCloud: "point_cloud" } },
    [JobType.MESH_SAMPLING]: {
      inputs: { meshes: ["mesh"] }, options: { outputFormat: "3DTilesGLBC", inputCrs: "EPSG:4978", sampling: 0.2 },
    },
    [JobType.MESH_OPTIMIZATION]: { inputs: { meshes: ["mesh"] }, options: { outputFormat: "3DTiles_1.1" } },
    [JobType.POINT_CLOUD_OPTIMIZATION]: { inputs: { pointClouds: ["point_cloud"] } },
    [JobType.VECTOR_OPTIMIZATION]: { inputs: { vectors: ["vector"] } },
    [JobType.TILE_MAP_OPTIMIZATION]: { inputs: { tileMaps: ["tile_map"] } },
  };

  for (const [type, specifications] of Object.entries(specificationsByType)) {
    it(`validates and preserves ${type} specifications`, () => {
      const data = { name: "JobName", type, iTwinId: "itwin", specifications };
      expect(JobCreateSchema.parse(data)).to.deep.equal(data);
    });
  }

  for (const [type, specifications] of [
    [JobType.PRODUCTION, specificationsByType[JobType.IMPORT_POINT_CLOUD]],
    [JobType.EVAL_S3D, specificationsByType[JobType.EVAL_S2D]],
    [JobType.CALIBRATION, specificationsByType[JobType.POINT_CLOUD_CONVERSION]],
    [JobType.MESH_SAMPLING, specificationsByType[JobType.MESH_OPTIMIZATION]],
    [JobType.TRAINING_S2D, specificationsByType[JobType.TRAINING_O2D]],
    [JobType.TRAINING_O2D, specificationsByType[JobType.TRAINING_S3D]],
  ]) {
    it(`rejects specifications for another job type when creating ${type}`, () => {
      const result = JobCreateSchema.safeParse({ type, iTwinId: "itwin", specifications });
      expect(result.success).to.equal(false);
      if (!result.success) {
        expect(result.error.issues.every((issue) => issue.path[0] === "specifications")).to.equal(true);
      }
    });
  }

  it("narrows parsed specifications using the job type", () => {
    const job = JobCreateSchema.parse({
      type: JobType.MESH_SAMPLING, iTwinId: "itwin",
      specifications: specificationsByType[JobType.MESH_SAMPLING],
    });
    if (job.type !== JobType.MESH_SAMPLING) {
      throw new Error("Expected a mesh sampling job");
    }
    expect(job.specifications.options?.sampling).to.equal(0.2);
  });

  it("rejects an unsupported job type", () => {
    const result = JobCreateSchema.safeParse({
      type: "UnsupportedJobType", iTwinId: "itwin",
      specifications: specificationsByType[JobType.MESH_SAMPLING],
    });
    expect(result.success).to.equal(false);
    if (!result.success) {
      expect(result.error.issues[0].path).to.deep.equal(["type"]);
    }
  });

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
      type: JobType.IMPORT_POINT_CLOUD,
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
      type: JobType.IMPORT_POINT_CLOUD,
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
      type: JobType.IMPORT_POINT_CLOUD,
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
  it("preserves a TrainingS2D job response", () => {
    const job = {
      id: "job1", type: "TrainingS2D", itwinId: "itwin", state: JobState.SUCCESS,
      executionInfo: { createdDateTime: new Date() }, userId: "user",
      specifications: {
        inputs: { segmentations2D: ["scene"], detectorName: "detector" },
        outputs: { detector: "detector/1.0", metrics: "metrics-id" }, options: { validationSplit: 0.25 },
      },
    };
    expect(JobResponseSchema.parse({ job }).job).to.deep.equal(job);
  });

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

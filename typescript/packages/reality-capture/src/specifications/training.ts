import { z } from "zod";

export const TrainingO2DInputsSchema = z.object({
  objects2Ds: z.array(z.string()).describe("List of 2D objects to train on."),
  preset: z.string().optional().describe("Path to a preset"),
  detectorName: z.string().describe("Name of the detector to train"),
});
export type TrainingO2DInputs = z.infer<typeof TrainingO2DInputsSchema>;

export const TrainingO2DOutputsSchema = z.object({
  detector: z.string().describe("Full detector information (name/version)"),
});
export type TrainingO2DOutputs = z.infer<typeof TrainingO2DOutputsSchema>;

export enum ImageFeature {
  RGB = "RGB"
}

export const TrainingO2DOptionsSchema = z.object({
  epochs: z
    .number().int()
    .gte(1, { message: "Must be greater than or equal to 1" })
    .describe("Number of times to iterate over the entire dataset")
    .optional(),
  versionNumber: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/, "Must be a version like '1' or '1.0'")
    .describe("String representing the version number for the newly trained detector.")
    .optional(),
  features: z
    .array(z.nativeEnum(ImageFeature))
    .describe("Features to use for the training.")
    .optional(),
});
export type TrainingO2DOptions = z.infer<typeof TrainingO2DOptionsSchema>;

export enum TrainingO2DOutputsCreate {
  DETECTOR = "detector"
}

export const TrainingO2DSpecificationsCreateSchema = z.object({
  inputs: TrainingO2DInputsSchema.describe("Inputs"),
  outputs: z
    .array(z.nativeEnum(TrainingO2DOutputsCreate))
    .describe("Outputs"),
  options: TrainingO2DOptionsSchema.describe("Options").optional(),
});
export type TrainingO2DSpecificationsCreate = z.infer<typeof TrainingO2DSpecificationsCreateSchema>;

export const TrainingO2DSpecificationsSchema = z.object({
  inputs: TrainingO2DInputsSchema.describe("Inputs"),
  outputs: TrainingO2DOutputsSchema.describe("Outputs"),
  options: TrainingO2DOptionsSchema.describe("Options").optional(),
});
export type TrainingO2DSpecifications = z.infer<typeof TrainingO2DSpecificationsSchema>;

export const TrainingS2DInputsSchema = z.object({
  segmentations2D: z.array(z.string().min(1)).length(1)
    .describe("One annotated ContextScene (file or directory) to train on."),
  preset: z.string().optional().describe("Path to a training preset JSON file"),
  detectorName: z.string().regex(/\S/, "Detector name must not be blank").describe("Name of the detector to train"),
});
export type TrainingS2DInputs = z.infer<typeof TrainingS2DInputsSchema>;

export const TrainingS2DOutputsSchema = z.object({
  detector: z.string().min(1).describe("Full detector information (name/version)"),
  metrics: z.string().min(1).optional().describe("Training metrics output, only available on configured deployments"),
});
export type TrainingS2DOutputs = z.infer<typeof TrainingS2DOutputsSchema>;

export const TrainingS2DOptionsSchema = z.object({
  epochs: z.number().int().positive().optional().describe("Number of training epochs (worker default: 2)"),
  validationSplit: z.number().gte(0).lt(1).optional()
    .describe("Fraction of source photos reserved for validation (worker default: 0)"),
  versionNumber: z.string().regex(/\S/, "Version must not be blank").optional()
    .describe("Version of the trained detector (worker default: 1.0)"),
  features: z.array(z.nativeEnum(ImageFeature)).max(1).optional().describe("Omit, leave empty or specify RGB"),
});
export type TrainingS2DOptions = z.infer<typeof TrainingS2DOptionsSchema>;

export enum TrainingS2DOutputsCreate {
  DETECTOR = "detector",
  /** Request only on deployments configured to produce training metrics. */
  METRICS = "metrics"
}

export const TrainingS2DSpecificationsCreateSchema = z.object({
  inputs: TrainingS2DInputsSchema.describe("Inputs"),
  outputs: z.array(z.nativeEnum(TrainingS2DOutputsCreate))
    .refine((outputs) => outputs.includes(TrainingS2DOutputsCreate.DETECTOR), "Detector output is required")
    .describe("Outputs"),
  options: TrainingS2DOptionsSchema.describe("Options").optional(),
});
export type TrainingS2DSpecificationsCreate = z.infer<typeof TrainingS2DSpecificationsCreateSchema>;

export const TrainingS2DSpecificationsSchema = z.object({
  inputs: TrainingS2DInputsSchema.describe("Inputs"),
  outputs: TrainingS2DOutputsSchema.describe("Outputs"),
  options: TrainingS2DOptionsSchema.describe("Options").optional(),
});
export type TrainingS2DSpecifications = z.infer<typeof TrainingS2DSpecificationsSchema>;

export const TrainingS3DInputsSchema = z.object({
  segmentations3D: z.array(z.string()).describe("List of 3D models to train on."),
  preset: z.string().optional().describe("Path to a preset"),
  detectorName: z.string().describe("Name of the detector to train"),
});
export type TrainingS3DInputs = z.infer<typeof TrainingS3DInputsSchema>;

export const TrainingS3DOutputsSchema = z.object({
  detector: z.string().describe("Full detector information (name/version)"),
});
export type TrainingS3DOutputs = z.infer<typeof TrainingS3DOutputsSchema>;

export enum Segmentation3DTrainingModel {
  SPLATNET = "SPLATNet",
  POINT_TRANSFORMER_V3 = "PointTransformerV3"
}

export enum PointCloudFeature {
  RGB = "RGB",
  NORMAL = "NORMAL",
  INTENSITY = "INTENSITY"
}

export const TrainingS3DOptionsSchema = z.object({
  epochs: z
    .number().int()
    .gte(1, { message: "Must be greater than or equal to 1" })
    .lte(100, { message: "Must be less than or equal to 100" })
    .describe("Number of time to iterate over the entire dataset")
    .optional(),
  spacing: z
    .number()
    .gt(0, { message: "Must be greater than 0" })
    .describe("Spacing of the pointcloud seen by the detector (in meters).")
    .optional(),
  model: z
    .nativeEnum(Segmentation3DTrainingModel)
    .describe("Training Model architecture to use.")
    .optional(),
  features: z
    .array(z.nativeEnum(PointCloudFeature))
    .describe("Features to use for the training.")
    .optional(),
  versionNumber: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/, "Must be a version like '1' or '1.0'")
    .describe("String representing the version number for the newly trained detector.")
    .optional(),
});
export type TrainingS3DOptions = z.infer<typeof TrainingS3DOptionsSchema>;

export enum TrainingS3DOutputsCreate {
  DETECTOR = "detector"
}

export const TrainingS3DSpecificationsCreateSchema = z.object({
  inputs: TrainingS3DInputsSchema.describe("Inputs"),
  outputs: z
    .array(z.nativeEnum(TrainingS3DOutputsCreate))
    .describe("Outputs"),
  options: TrainingS3DOptionsSchema.describe("Options").optional(),
});
export type TrainingS3DSpecificationsCreate = z.infer<typeof TrainingS3DSpecificationsCreateSchema>;

export const TrainingS3DSpecificationsSchema = z.object({
  inputs: TrainingS3DInputsSchema.describe("Inputs"),
  outputs: TrainingS3DOutputsSchema.describe("Outputs"),
  options: TrainingS3DOptionsSchema.describe("Options").optional(),
});
export type TrainingS3DSpecifications = z.infer<typeof TrainingS3DSpecificationsSchema>;
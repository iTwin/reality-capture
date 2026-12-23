from pydantic import BaseModel, Field, field_validator
from typing import Annotated, Optional
from enum import Enum


class TrainingO2DInputs(BaseModel):
    objects2ds: list[str] = Field(
        description="List of 2D objects to train on.",
        alias="objects2Ds"
    )
    preset: Optional[str] = Field(default=None, description="Path to a preset")
    detector_name: str = Field(description="Name of the detector to train", alias="detectorName")


class TrainingO2DOutputs(BaseModel):
    detector: str = Field(description="Full detector information (name/version)")


class ImageFeature(Enum):
    RGB = "RGB"


class TrainingO2DOptions(BaseModel):
    epochs: Optional[int] = Field(
        None, description="Number of times to iterate over the entire dataset", ge=1
    )
    version_number: Optional[str] = Field(
        None,
        description="String representing the version number for the newly trained detector.",
        alias="versionNumber",
        pattern=r"^\d+(?:\.\d+)?$"
    )
    features: Optional[list[ImageFeature]] = Field(None, description="Features to use for the training.")


class TrainingO2DOutputsCreate(Enum):
    DETECTOR = "detector"


class TrainingO2DSpecificationsCreate(BaseModel):
    inputs: TrainingO2DInputs = Field(description="Inputs")
    outputs: list[TrainingO2DOutputsCreate] = Field(description="Outputs")
    options: Optional[TrainingO2DOptions] = Field(None, description="Options")


class TrainingO2DSpecifications(BaseModel):
    inputs: TrainingO2DInputs = Field(description="Inputs")
    outputs: TrainingO2DOutputs = Field(description="Outputs")
    options: Optional[TrainingO2DOptions] = Field(None, description="Options")


class TrainingS2DInputs(BaseModel):
    segmentations_2d: list[Annotated[str, Field(min_length=1)]] = Field(
        alias="segmentations2D", min_length=1, max_length=1,
        description="One annotated ContextScene reference (scene file or directory).",
    )
    preset: Optional[str] = Field(None, description="Path to a training preset")
    detector_name: str = Field(alias="detectorName", pattern=r"\S", description="Name of the detector to train")


class TrainingS2DOutputs(BaseModel):
    detector: str = Field(min_length=1, description="Full detector information (name/version)")
    metrics: Optional[str] = Field(None, min_length=1, description="Metrics output reference, if requested and supported")


class TrainingS2DOptions(BaseModel):
    epochs: Optional[int] = Field(None, gt=0, strict=True, description="Number of times to iterate over the entire dataset")
    validation_split: Optional[float] = Field(
        None, alias="validationSplit", ge=0, lt=1, allow_inf_nan=False, strict=True,
        description="Fraction of the dataset used for validation",
    )
    version_number: Optional[str] = Field(
        None, alias="versionNumber", pattern=r"\S", description="Version of the new detector"
    )
    features: Optional[list[ImageFeature]] = Field(
        None, max_length=1, description="Image features; the worker uses RGB if empty or omitted"
    )


class TrainingS2DOutputsCreate(Enum):
    DETECTOR = "detector"
    METRICS = "metrics"


class TrainingS2DSpecificationsCreate(BaseModel):
    inputs: TrainingS2DInputs = Field(description="Inputs")
    outputs: list[TrainingS2DOutputsCreate] = Field(description="Outputs")
    options: Optional[TrainingS2DOptions] = Field(None, description="Options")

    @field_validator("outputs")
    @classmethod
    def require_detector(cls, outputs):
        if TrainingS2DOutputsCreate.DETECTOR not in outputs:
            raise ValueError("TrainingS2D outputs must include detector")
        return outputs


class TrainingS2DSpecifications(BaseModel):
    inputs: TrainingS2DInputs = Field(description="Inputs")
    outputs: TrainingS2DOutputs = Field(description="Outputs")
    options: Optional[TrainingS2DOptions] = Field(None, description="Options")


class TrainingS3DInputs(BaseModel):
    segmentations_3d: list[str] = Field(
        description="List of 3D models to train on.",
        alias="segmentations3D"
    )
    preset: Optional[str] = Field(default=None, description="Path to a preset")
    detector_name: str = Field(description="Name of the detector to train", alias="detectorName")


class TrainingS3DOutputs(BaseModel):
    detector: str = Field(description="Full detector information (name/version)")


class Segmentation3DTrainingModel(str, Enum):
    SPLATNET = "SPLATNet"
    POINT_TRANSFORMER_V3 = "PointTransformerV3"


class PointCloudFeature(str, Enum):
    RGB = "RGB"
    NORMAL = "NORMAL"
    INTENSITY = "INTENSITY"


class TrainingS3DOptions(BaseModel):
    epochs: Optional[int] = Field(
        None, description="Number of time to iterate over the entire dataset", ge=1, le=100
    )
    spacing: Optional[float] = Field(
        None,
        description="Spacing of the pointcloud seen by the detector (in meters).",
        gt=0
    )
    model: Optional[Segmentation3DTrainingModel] = Field(None, description="Training Model architecture to use.")
    features: Optional[list[PointCloudFeature]] = Field(None, description="Features to use for the training.")
    version_number: Optional[str] = Field(
        None,
        description="String representing the version number for the newly trained detector.",
        alias="versionNumber",
        pattern=r"^\d+(?:\.\d+)?$"
    )


class TrainingS3DOutputsCreate(Enum):
    DETECTOR = "detector"


class TrainingS3DSpecificationsCreate(BaseModel):
    inputs: TrainingS3DInputs = Field(description="Inputs")
    outputs: list[TrainingS3DOutputsCreate] = Field(description="Outputs")
    options: Optional[TrainingS3DOptions] = Field(None, description="Options")


class TrainingS3DSpecifications(BaseModel):
    inputs: TrainingS3DInputs = Field(description="Inputs")
    outputs: TrainingS3DOutputs = Field(description="Outputs")
    options: Optional[TrainingS3DOptions] = Field(None, description="Options")

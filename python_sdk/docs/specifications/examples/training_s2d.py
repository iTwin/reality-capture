from reality_capture.service.job import JobCreate, JobType
from reality_capture.specifications import training

specifications = training.TrainingS2DSpecificationsCreate(
    inputs=training.TrainingS2DInputs(
        segmentations2D=["401975b7-0c0a-4498-5896-84987921f4bb"],  # Annotated ContextScene ID
        detectorName="building-segmentation",
    ),
    outputs=[training.TrainingS2DOutputsCreate.DETECTOR],
    options=training.TrainingS2DOptions(epochs=4, validationSplit=0.2),
)
job = JobCreate(type=JobType.TRAINING_S2D, iTwinId="your-itwin-id", specifications=specifications)

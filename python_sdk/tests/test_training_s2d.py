import json
from unittest.mock import Mock, patch

import pytest
from pydantic import ValidationError

from reality_capture.service.job import JobCreate, JobType, Service
from reality_capture.service.service import RealityCaptureService
from reality_capture.specifications import training


@pytest.mark.parametrize("scene", ["scene-id", "dataset/ContextScene.json", "dataset/", "https://example.invalid/scene"])
def test_minimal_training_s2d(scene):
    inputs = {"segmentations2D": [scene], "detectorName": "trees"}
    specs = training.TrainingS2DSpecificationsCreate(inputs=inputs, outputs=[training.TrainingS2DOutputsCreate.DETECTOR])
    assert specs.inputs.segmentations_2d == [scene]
    assert json.loads(specs.model_dump_json(by_alias=True, exclude_none=True)) == {"inputs": inputs, "outputs": ["detector"]}


def test_training_s2d_defaults_and_explicit_empty_features():
    options = training.TrainingS2DOptions()
    assert (options.epochs, options.validation_split, options.version_number, options.features) == (None, None, None, None)
    assert options.model_dump(by_alias=True, exclude_none=True) == {}
    explicit = {"epochs": 2, "validationSplit": 0, "versionNumber": "1.0", "features": []}
    assert training.TrainingS2DOptions(**explicit).model_dump(by_alias=True) == explicit


@pytest.mark.parametrize("changes, missing", [
    ({}, "segmentations2D"), ({}, "detectorName"),
    ({"segmentations2D": "scene"}, None), ({"segmentations2D": [42]}, None),
    ({"segmentations2D": []}, None), ({"segmentations2D": [""]}, None),
    ({"segmentations2D": ["a", "b"]}, None), ({"detectorName": "  "}, None),
])
def test_invalid_training_s2d_inputs(changes, missing):
    data = {"segmentations2D": ["scene"], "detectorName": "trees", **changes}
    if missing:
        del data[missing]
    with pytest.raises(ValidationError):
        training.TrainingS2DInputs(**data)


@pytest.mark.parametrize("key, value", [
    ("epochs", 0), ("epochs", -1), ("epochs", 1.5), ("epochs", True), ("epochs", "2"),
    ("validationSplit", -0.1), ("validationSplit", 1), ("validationSplit", float("nan")),
    ("validationSplit", float("inf")), ("validationSplit", True), ("validationSplit", "0.5"),
    ("versionNumber", ""), ("versionNumber", "   "), ("versionNumber", 1.0),
    ("features", ["RGB", "RGB"]), ("features", ["DEPTH"]), ("features", "RGB"),
])
def test_invalid_training_s2d_options(key, value):
    with pytest.raises(ValidationError):
        training.TrainingS2DOptions(**{key: value})


@pytest.mark.parametrize("model, outputs", [
    (training.TrainingS2DSpecificationsCreate, []),
    (training.TrainingS2DSpecificationsCreate, ["metrics"]),
    (training.TrainingS2DSpecificationsCreate, ["detector", "report"]),
    (training.TrainingS2DSpecifications, {"metrics": "bkt:metrics"}),
])
def test_invalid_training_s2d_outputs(model, outputs):
    with pytest.raises(ValidationError):
        model(inputs={"segmentations2D": ["scene"], "detectorName": "trees"}, outputs=outputs)


@pytest.mark.parametrize("with_metrics", [False, True])
def test_training_s2d_service_round_trip(with_metrics):
    inputs = {"segmentations2D": ["scene-id"], "detectorName": "trees"}
    options = {"validationSplit": 0.25}
    requested, delivered = ["detector"], {"detector": "trees/1.0"}
    if with_metrics:
        inputs["preset"] = "bkt:presets/train.json"
        options.update(epochs=101, versionNumber="release-2", features=["RGB"])
        requested.append("metrics")
        delivered = {"detector": "trees/release-2", "metrics": "https://example.invalid/metrics"}
    spec = {"inputs": inputs, "outputs": requested, "options": options}
    job = JobCreate(type=JobType.TRAINING_S2D, iTwinId="itwin", specifications=spec)
    returned_spec = {**spec, "outputs": delivered}
    response = Mock(status_code=201)
    response.json.return_value = {"job": {
        "id": "job-id", "iTwinId": "itwin", "type": "TrainingS2D", "state": "Queued", "userId": "user",
        "executionInfo": {"createdDateTime": "2026-01-01T00:00:00Z"}, "specifications": returned_spec,
    }}
    service = RealityCaptureService(Mock())
    with patch.object(service._session, "request", return_value=response) as request:
        result = service.submit_job(job)
    assert request.call_args.args == ("POST", "https://api.bentley.com/reality-analysis/jobs")
    payload = json.loads(request.call_args.kwargs["data"])
    assert payload["type"] == "TrainingS2D"
    assert payload["specifications"] == {
        "inputs": {"preset": None, **inputs},
        "outputs": requested,
        "options": {"epochs": None, "validationSplit": None, "versionNumber": None, "features": None, **options},
    }
    assert not result.is_error()
    assert result.value.get_appropriate_service() == Service.ANALYSIS
    restored = result.value.specifications
    assert isinstance(restored, training.TrainingS2DSpecifications)
    assert json.loads(restored.model_dump_json(by_alias=True, exclude_none=True)) == returned_spec
    if with_metrics:
        assert restored.options.features == [training.ImageFeature.RGB]

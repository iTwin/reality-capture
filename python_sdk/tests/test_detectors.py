import responses
import json
import os
from unittest.mock import patch

from reality_capture.service.detectors import (DetectorBase, DetectorType, DetectorVersionCreate, Capabilities,
                                               DetectorUpdate)
from reality_capture.service.service import RealityCaptureService


class FakeTokenFactory:
    @staticmethod
    def get_token() -> str:
        return "Bearer invalid"


class TestServiceDetector:
    # Utils
    def setup_method(self, _):
        self.ftf = FakeTokenFactory()
        self.rcs = RealityCaptureService(self.ftf)
        cf = os.path.dirname(os.path.abspath(__file__))
        self.data_folder = os.path.join(cf, "data")

    def teardown_method(self, test_method):
        pass

    @responses.activate
    def test_get_detector_ill_formed(self):
        responses.add(responses.GET, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.get_detector("mydetector")
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_get_detector_401(self):
        responses.add(responses.GET, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.get_detector("mydetector")
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_get_detector_200(self):
        with open(f"{self.data_folder}/detector_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET, f'https://api.bentley.com/reality-analysis/detectors/%40bentley%2Fbentley-city-a-s3d',
                      json=payload, status=200)
        response = self.rcs.get_detector("@bentley/bentley-city-a-s3d")
        assert not response.is_error()
        assert response.value.detector.name == "@bentley/bentley-city-a-s3d"

    def test_get_detector_unsupported_service(self):
        with patch.object(self.rcs, "_get_correct_url", side_effect=NotImplementedError("unsupported")):
            response = self.rcs.get_detector("mydetector")
        assert response.is_error()
        assert response.status_code == 400
        assert "Could not get detector" in response.error.error.message

    def test_detector_methods_unsupported_service(self):
        db = DetectorBase(name="mydetector", type=DetectorType.PHOTO_OBJECT_DETECTOR)
        du = DetectorUpdate(displayName="mydetector2", description="desc", documentationUrl="https://www.bentley.com")
        dvc = DetectorVersionCreate(versionNumber="1.0",
                                    capabilities=Capabilities(labels=["signs"], exports=["Objects"]))

        with patch.object(self.rcs, "_get_correct_url", side_effect=NotImplementedError("unsupported")):
            create_response = self.rcs.create_detector(db)
            update_response = self.rcs.update_detector("mydetector", du)
            delete_response = self.rcs.delete_detector("mydetector")
            create_version_response = self.rcs.create_detector_version("mydetector", dvc)
            delete_version_response = self.rcs.delete_detector_version("mydetector", "1.0")
            publish_response = self.rcs.publish_detector_version("mydetector", "1.0")
            unpublish_response = self.rcs.unpublish_detector_version("mydetector", "1.0")
            complete_response = self.rcs.complete_detector_version_upload("mydetector", "1.0")

        assert create_response.is_error()
        assert create_response.status_code == 400
        assert "Could not create detector" in create_response.error.error.message

        assert update_response.is_error()
        assert update_response.status_code == 400
        assert "Could not update detector" in update_response.error.error.message

        assert delete_response.is_error()
        assert delete_response.status_code == 400
        assert "Could not delete detector" in delete_response.error.error.message

        assert create_version_response.is_error()
        assert create_version_response.status_code == 400
        assert "Could not create detector version" in create_version_response.error.error.message

        assert delete_version_response.is_error()
        assert delete_version_response.status_code == 400
        assert "Could not delete detector version" in delete_version_response.error.error.message

        assert publish_response.is_error()
        assert publish_response.status_code == 400
        assert "Could not publish detector version" in publish_response.error.error.message

        assert unpublish_response.is_error()
        assert unpublish_response.status_code == 400
        assert "Could not unpublish detector version" in unpublish_response.error.error.message

        assert complete_response.is_error()
        assert complete_response.status_code == 400
        assert "Could not complete the upload of the detector version" in complete_response.error.error.message

    @responses.activate
    def test_get_detectors_ill_formed(self):
        responses.add(responses.GET, f'https://api.bentley.com/reality-analysis/detectors',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.get_detectors()
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_get_detectors_401(self):
        responses.add(responses.GET, f'https://api.bentley.com/reality-analysis/detectors',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.get_detectors()
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_get_detectors_200(self):
        with open(f"{self.data_folder}/detectors_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET, f'https://api.bentley.com/reality-analysis/detectors',
                      json=payload, status=200)
        response = self.rcs.get_detectors()
        assert not response.is_error()
        assert len(response.value.detectors) == 2

    @responses.activate
    def test_get_detectors_with_filter_200(self):
        with open(f"{self.data_folder}/detectors_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(
            responses.GET,
            "https://api.bentley.com/reality-analysis/detectors?$filter=exports+in+%28%27Polygons%27%29",
            json=payload,
            status=200,
        )
        response = self.rcs.get_detectors("exports in ('Polygons')")
        assert not response.is_error()
        assert len(response.value.detectors) == 2
        assert responses.calls[0].request.url == \
            "https://api.bentley.com/reality-analysis/detectors?%24filter=exports+in+%28%27Polygons%27%29"

    @responses.activate
    def test_get_detectors_change_detector_200(self):
        payload = {"detectors": [{"name": "my-cd-detector", "type": "PointCloudChangeDetector", "latestVersion": "1.0"}]}
        responses.add(responses.GET, 'https://api.bentley.com/reality-analysis/detectors',
                      json=payload, status=200)
        response = self.rcs.get_detectors()
        assert not response.is_error()
        assert response.value.detectors[0].type == DetectorType.POINT_CLOUD_CHANGE_DETECTOR

    @responses.activate
    def test_delete_detector_ill_formed(self):
        responses.add(responses.DELETE, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.delete_detector("mydetector")
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_delete_detector_401(self):
        responses.add(responses.DELETE, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.delete_detector("mydetector")
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_delete_detector_204(self):
        responses.add(responses.DELETE, f'https://api.bentley.com/reality-analysis/detectors/%40bentley%2Fbentley-city-a-s3d',
                      status=204)
        response = self.rcs.delete_detector("@bentley/bentley-city-a-s3d")
        assert not response.is_error()
        assert response.value is None

    @responses.activate
    def test_delete_detector_version_ill_formed(self):
        responses.add(responses.DELETE, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.delete_detector_version("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_delete_detector_version_401(self):
        responses.add(responses.DELETE, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.delete_detector_version("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_delete_detector_version_204(self):
        responses.add(responses.DELETE, f'https://api.bentley.com/reality-analysis/detectors/%40bentley%2Fbentley-city-a-s3d/versions/1.0',
                      status=204)
        response = self.rcs.delete_detector_version("@bentley/bentley-city-a-s3d", "1.0")
        assert not response.is_error()
        assert response.value is None

    @responses.activate
    def test_create_detector_ill_formed(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors',
                      json={"bad": "response"},
                      status=400)
        db = DetectorBase(name="mydetector", type=DetectorType.PHOTO_OBJECT_DETECTOR)
        response = self.rcs.create_detector(db)
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_create_detector_401(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        db = DetectorBase(name="mydetector", type=DetectorType.PHOTO_OBJECT_DETECTOR)
        response = self.rcs.create_detector(db)
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_create_detector_201(self):
        with open(f"{self.data_folder}/detector_create_201.json", 'r') as payload_data:
            payload = json.load(payload_data)
        db = DetectorBase(name="mydetector", type=DetectorType.PHOTO_OBJECT_DETECTOR)
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors',
                      status=201, json=payload)
        response = self.rcs.create_detector(db)
        assert not response.is_error()
        assert response.value.detector.name == "mydetector"

    @responses.activate
    def test_create_detector_version_ill_formed(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions',
                      json={"bad": "response"},
                      status=400)
        dvc = DetectorVersionCreate(versionNumber="1.0",
                                    capabilities=Capabilities(labels=["signs"], exports=["Objects"]))
        response = self.rcs.create_detector_version("mydetector", dvc)
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_create_detector_version_401(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        dvc = DetectorVersionCreate(versionNumber="1.0",
                                    capabilities=Capabilities(labels=["signs"], exports=["Objects"]))
        response = self.rcs.create_detector_version("mydetector", dvc)
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_create_detector_version_201(self):
        with open(f"{self.data_folder}/detector_create_version_201.json", 'r') as payload_data:
            payload = json.load(payload_data)
        dvc = DetectorVersionCreate(versionNumber="1.0",
                                    capabilities=Capabilities(labels=["signs"], exports=["Objects"]))
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions',
                      status=201, json=payload)
        response = self.rcs.create_detector_version("mydetector", dvc)
        assert not response.is_error()
        assert response.value.version.version_number == "1.0"

    @responses.activate
    def test_complete_detector_version_ill_formed(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/complete',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.complete_detector_version_upload("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_complete_detector_version_401(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/complete',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.complete_detector_version_upload("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_complete_detector_version_204(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/complete',
                      status=204)
        response = self.rcs.complete_detector_version_upload("mydetector", "1.0")
        assert not response.is_error()
        assert response.value is None

    @responses.activate
    def test_update_detector_ill_formed(self):
        responses.add(responses.PATCH, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      json={"bad": "response"},
                      status=400)
        du = DetectorUpdate(displayName="mydetector2", description="desc", documentationUrl="https://www.bentley.com")
        response = self.rcs.update_detector("mydetector", du)
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_update_detector_401(self):
        responses.add(responses.PATCH, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        du = DetectorUpdate(displayName="My detector", description="desc", documentationUrl="https://www.bentley.com")
        response = self.rcs.update_detector("mydetector", du)
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_update_detector_200(self):
        with open(f"{self.data_folder}/detector_update_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        du = DetectorUpdate(displayName="mydetector2", description="desc", documentationUrl="https://www.bentley.com")
        responses.add(responses.PATCH, f'https://api.bentley.com/reality-analysis/detectors/mydetector',
                      status=200, json=payload)
        response = self.rcs.update_detector("mydetector", du)
        assert not response.is_error()
        assert response.value.detector.name == "mydetector2"

    @responses.activate
    def test_publish_detector_ill_formed(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/publish',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.publish_detector_version("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_publish_detector_401(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/publish',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.publish_detector_version("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_publish_detector_204(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/publish',
                      status=204)
        response = self.rcs.publish_detector_version("mydetector", "1.0")
        assert not response.is_error()
        assert response.value is None

    @responses.activate
    def test_unpublish_detector_ill_formed(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/unpublish',
                      json={"bad": "response"},
                      status=400)
        response = self.rcs.unpublish_detector_version("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "UnknownError"

    @responses.activate
    def test_unpublish_detector_401(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/unpublish',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        response = self.rcs.unpublish_detector_version("mydetector", "1.0")
        assert response.is_error()
        assert response.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_unpublish_detector_204(self):
        responses.add(responses.POST, f'https://api.bentley.com/reality-analysis/detectors/mydetector/versions/1.0/unpublish',
                      status=204)
        response = self.rcs.unpublish_detector_version("mydetector", "1.0")
        assert not response.is_error()
        assert response.value is None

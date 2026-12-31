from reality_capture.service.job import Job, JobCreate, JobType, Service
from reality_capture.specifications.calibration import CalibrationSpecifications
from reality_capture.specifications.change_detection import ChangeDetectionSpecifications
from reality_capture.specifications.constraints import ConstraintsSpecifications
from reality_capture.specifications.eval_o2d import EvalO2DSpecifications
from reality_capture.specifications.eval_o3d import EvalO3DSpecifications
from reality_capture.specifications.eval_s2d import EvalS2DSpecifications
from reality_capture.specifications.eval_s3d import EvalS3DSpecifications
from reality_capture.specifications.eval_sortho import EvalSOrthoSpecifications
from reality_capture.specifications.fill_image_properties import FillImagePropertiesSpecifications
from reality_capture.specifications.gaussian_splats import GaussianSplatsSpecifications
from reality_capture.specifications.import_point_cloud import ImportPCSpecifications
from reality_capture.specifications.objects2d import Objects2DSpecifications
from reality_capture.specifications.production import ProductionSpecifications
from reality_capture.specifications.reconstruction import ReconstructionSpecifications
from reality_capture.specifications.segmentation2d import Segmentation2DSpecifications
from reality_capture.specifications.segmentation3d import Segmentation3DSpecifications
from reality_capture.specifications.segmentation_orthophoto import SegmentationOrthophotoSpecifications
from reality_capture.specifications.tiling import TilingSpecifications
from reality_capture.specifications.training import TrainingO2DSpecifications
from reality_capture.specifications.touchup import TouchUpImportSpecifications, TouchUpExportSpecifications
from reality_capture.specifications.training import TrainingS3DSpecifications
from reality_capture.specifications.water_constraints import WaterConstraintsSpecifications
from reality_capture.specifications.training import (TrainingChangeDetectionSpecifications, ChangeDetectionTrainingModel,
                                                     ChangeDetectionPointCloudFeature)
from reality_capture.specifications.clearance_checker import ClearanceCheckerSpecifications
from reality_capture.specifications.clearance_footprint import ClearanceFootprintSpecifications
from reality_capture.specifications.point_cloud_conversion import PointCloudConversionSpecifications
from reality_capture.specifications.point_cloud_optimization import PCOptimizationSpecifications
from reality_capture.specifications.mesh_sampling import MeshSamplingSpecifications
from reality_capture.specifications.mesh_optimization import MeshOptimizationSpecifications, MeshOptimizationSpecificationsCreate
from reality_capture.specifications.tile_map_optimization import TileMapOptimizationSpecifications
from reality_capture.specifications.vector_optimization import VectorOptimizationSpecifications
#from reality_capture.specifications.cs_tiler import ContextSceneTilerSpecifications
import pytest
from pydantic import ValidationError
from unittest.mock import patch, MagicMock
import reality_capture.service.job as job_module

class TestJobValidator:
    j_base = {
        "id": "uuid",
        "name": "test",
        "iTwinId": "uuidit",
        "state": "Active",
        "executionInfo": {
            "createdDateTime": "2025-01-19T14:30:00Z"
        },
        "userId": "myuser"
    }

    def test_validation_fip(self):
        j = self.j_base.copy()
        j["type"] = "FillImageProperties"
        j["specifications"] = {
            "inputs": {
                "imageCollections": ["ic_id"]
            },
            "outputs": {
                "scene": "sceneid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, FillImagePropertiesSpecifications)

    def test_validation_calibration(self):
        j = self.j_base.copy()
        j["type"] = "Calibration"
        j["specifications"] = {
            "inputs": {
                "scene": "scene_id"
            },
            "outputs": {
                "scene": "sceneid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, CalibrationSpecifications)

    def test_validation_change_detection(self):
        j = self.j_base.copy()
        j["type"] = "ChangeDetection"
        j["specifications"] = {
            "inputs": {
                "model3DA": "modela",
                "model3DB": "modelb"
            },
            "outputs": {
                "segmentedModel3DA": "rdid_seg_a",
                "segmentedModel3DB": "rdid_seg_b",
                "segmentation3DA": "rdid_segmentation_a",
                "segmentation3DB": "rdid_segmentation_b",
                "locations3DA": "loca_rdid",
                "locations3DAAsGeoJSON": "geojsona_rdid",
                "locations3DAAsSHP": "shpa_rdid",
                "locations3DB": "locb_rdid",
                "locations3DBAsGeoJSON": "geojsonb_rdid",
                "locations3DBAsSHP": "shpb_rdid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ChangeDetectionSpecifications)
        outputs = job.specifications.outputs
        assert outputs.segmented_model_3d_a == "rdid_seg_a"
        assert outputs.segmented_model_3d_b == "rdid_seg_b"
        assert outputs.segmentation_3d_a == "rdid_segmentation_a"
        assert outputs.segmentation_3d_b == "rdid_segmentation_b"
        assert outputs.locations3d_a == "loca_rdid"
        assert outputs.locations3d_a_as_geojson == "geojsona_rdid"
        assert outputs.locations3d_a_as_shp == "shpa_rdid"
        assert outputs.locations3d_b == "locb_rdid"
        assert outputs.locations3d_b_as_geojson == "geojsonb_rdid"
        assert outputs.locations3d_b_as_shp == "shpb_rdid"

    def test_validation_change_detection_with_detector(self):
        j = self.j_base.copy()
        j["type"] = "ChangeDetection"
        j["specifications"] = {
            "inputs": {
                "model3DA": "modela",
                "model3DB": "modelb",
                "pointCloudChangeDetector": "detector_rdid"
            },
            "outputs": {
                "segmentation3DA": "rdid_segmentation_a",
                "segmentation3DB": "rdid_segmentation_b"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ChangeDetectionSpecifications)
        assert job.specifications.inputs.point_cloud_change_detector == "detector_rdid"
        assert job.specifications.outputs.segmentation_3d_a == "rdid_segmentation_a"
        assert job.specifications.outputs.segmentation_3d_b == "rdid_segmentation_b"

        dumped = job.specifications.model_dump(by_alias=True)
        assert dumped["inputs"]["pointCloudChangeDetector"] == "detector_rdid"

    def test_validation_constraints(self):
        j = self.j_base.copy()
        j["type"] = "Constraints"
        j["specifications"] = {
            "inputs": {
                "modelingReference": "mfid",
                "constraints_to_delete": ["4161f47e-24b4-4f97-802e-d68b71bdcb65"]
            },
            "outputs": {
                "addedConstraintsInfo": "bkt:youpi/t.json"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ConstraintsSpecifications)

    def test_validation_eval_o2d(self):
        j = self.j_base.copy()
        j["type"] = "EvalO2D"
        j["specifications"] = {
            "inputs": {
                "reference": "mfid",
                "prediction": "predid"
            },
            "outputs": {
                "objects2D": "objid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, EvalO2DSpecifications)

    def test_validation_eval_o3d(self):
        j = self.j_base.copy()
        j["type"] = "EvalO3D"
        j["specifications"] = {
            "inputs": {
                "reference": "mfid",
                "prediction": "predid"
            },
            "outputs": {
                "objects3D": "objid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, EvalO3DSpecifications)

    def test_validation_eval_s2d(self):
        j = self.j_base.copy()
        j["type"] = "EvalS2D"
        j["specifications"] = {
            "inputs": {
                "reference": "mfid",
                "prediction": "predid"
            },
            "outputs": {
                "segmentation2D": "sid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, EvalS2DSpecifications)

    def test_validation_eval_s3d(self):
        j = self.j_base.copy()
        j["type"] = "EvalS3D"
        j["specifications"] = {
            "inputs": {
                "reference": "mfid",
                "prediction": "predid"
            },
            "outputs": {
                "segmentation3D": "sid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, EvalS3DSpecifications)

    def test_validation_eval_sortho(self):
        j = self.j_base.copy()
        j["type"] = "EvalSOrtho"
        j["specifications"] = {
            "inputs": {
                "reference": "mfid",
                "prediction": "predid"
            },
            "outputs": {
                "segmentation2D": "sid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, EvalSOrthoSpecifications)

    def test_validation_gs(self):
        j = self.j_base.copy()
        j["type"] = "GaussianSplats"
        j["specifications"] = {
            "inputs": {
                "scene": "mfid"
            },
            "outputs": {
                "splats": "sid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, GaussianSplatsSpecifications)

    def test_validation_ipc(self):
        j = self.j_base.copy()
        j["type"] = "ImportPointCloud"
        j["specifications"] = {
            "inputs": {
                "scene": "mfid"
            },
            "outputs": {
                "scene": "sid",
                "scanCollection": "sid2"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ImportPCSpecifications)

    def test_validation_o2d(self):
        j = self.j_base.copy()
        j["type"] = "Objects2D"
        j["specifications"] = {
            "inputs": {
                "photos": "mfid"
            },
            "outputs": {
                "objects2D": "sid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, Objects2DSpecifications)

    def test_validation_prod(self):
        j = self.j_base.copy()
        j["type"] = "Production"
        j["specifications"] = {
            "inputs": {
                "scene": "mfid",
                "modelingReference": "rmid"
            },
            "outputs": {
                "exports": [{"location": "eid", "format": "LAS"}]
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ProductionSpecifications)

    def test_validation_recons(self):
        j = self.j_base.copy()
        j["type"] = "Reconstruction"
        j["specifications"] = {
            "inputs": {
                "scene": "mfid",
            },
            "outputs": {
                "exports": [{"location": "eid", "format": "LAS"}]
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ReconstructionSpecifications)

    def test_validation_s2d(self):
        j = self.j_base.copy()
        j["type"] = "Segmentation2D"
        j["specifications"] = {
            "inputs": {
                "photos": "mfid",
            },
            "outputs": {
                "segmentation2D": "s2did",
                "segmentation3D": "s3did",
                "segmentedModel3D": "sm3did",
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, Segmentation2DSpecifications)
        assert job.specifications.outputs.segmentation3d == "s3did"
        assert job.specifications.outputs.segmented_model_3d == "sm3did"

    def test_validation_s3d(self):
        j = self.j_base.copy()
        j["type"] = "Segmentation3D"
        j["specifications"] = {
            "inputs": {
                "model3D": "mfid",
            },
            "outputs": {
                "segmentation3D": "s3did",
                "locations3D": "loc3did",
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, Segmentation3DSpecifications)
        assert job.specifications.outputs.locations3d == "loc3did"

    def test_validation_sortho(self):
        j = self.j_base.copy()
        j["type"] = "SegmentationOrthophoto"
        j["specifications"] = {
            "inputs": {
                "orthophoto": "mfid",
                "orthophotoSegmentationDetector": "detector"
            },
            "outputs": {
                "segmentation2D": "s2did"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, SegmentationOrthophotoSpecifications)

    def test_validation_tiling(self):
        j = self.j_base.copy()
        j["type"] = "Tiling"
        j["specifications"] = {
            "inputs": {
                "scene": "mfid"
            },
            "outputs": {
                "modelingReference": {
                    "location": "rmid"
                }
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, TilingSpecifications)

    def test_validation_tui(self):
        j = self.j_base.copy()
        j["type"] = "TouchUpImport"
        j["specifications"] = {
            "inputs": {
                "modelingReference": "mfid",
                "touchUpData": "tud"
            },
            "outputs": {
                "importInfo": "bkt:tui.json"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, TouchUpImportSpecifications)

    def test_validation_tue(self):
        j = self.j_base.copy()
        j["type"] = "TouchUpExport"
        j["specifications"] = {
            "inputs": {
                "modelingReference": "mfid"
            },
            "outputs": {
                "touchUpData": "data"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, TouchUpExportSpecifications)

    def test_validation_training_s3d(self):
        j = self.j_base.copy()
        j["type"] = "TrainingS3D"
        j["specifications"] = {
            "inputs": {
                "segmentations3D": ["rdid"],
                "detectorName": "my_detector"
            },
            "outputs": {
                "detector": "my_detector/1.0"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, TrainingS3DSpecifications)

    def test_validation_wc(self):
        j = self.j_base.copy()
        j["type"] = "WaterConstraints"
        j["specifications"] = {
            "inputs": {
                "modelingReference": "mfid",
                "scene": "sid"
            },
            "outputs": {
                "constraints": "bkt:constraints"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, WaterConstraintsSpecifications)

    def test_validation_clearance_checker(self):
        j = self.j_base.copy()
        j["type"] = "ClearanceChecker"
        j["specifications"] = {
            "inputs": {
                "model3D": "mfid",
                "footprints": "fid"
            },
            "outputs": {
                "clearance": "cid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ClearanceCheckerSpecifications)

    def test_validation_clearance_footprint(self):
        j = self.j_base.copy()
        j["type"] = "ClearanceFootprint"
        j["specifications"] = {
            "inputs": {
                "segmentation3D": "mfid",
                "objects3D": "fid"
            },
            "outputs": {
                "footprints": "cid"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, ClearanceFootprintSpecifications)

    def test_validation_training_o2d(self):
        j = self.j_base.copy()
        j["type"] = "TrainingO2D"
        j["specifications"] = {
            "inputs": {
                "objects2Ds": ["scene_id"],
                "detectorName": "detector"
            },
            "outputs": {
                "detector": "detector/1.0"
            },
            "options": {
                "epochs": 10,
                "versionNumber": "1.0",
                "features": ["RGB"]
            }
        }
        job = Job(**j)
        assert job.type == JobType.TRAINING_O2D
        assert isinstance(job.specifications, TrainingO2DSpecifications)
        assert job.specifications.inputs.objects2ds == ["scene_id"]
        assert job.specifications.outputs.detector == "detector/1.0"
        assert job.get_appropriate_service() == Service.ANALYSIS
        assert job.model_dump(mode="json", by_alias=True, exclude_none=True)["specifications"] == j["specifications"]

    def test_validation_unsupported_job_type_raises(self):
        j = self.j_base.copy()
        j["specifications"] = {"inputs": {}, "outputs": {}}
        unsupported = "UnsupportedJobType"
        j["type"] = unsupported
        with pytest.raises(Exception) as exc_info:
            Job.set_specification_validation_model.__func__(
                Job, j["specifications"], MagicMock(data={"type": unsupported})
            )
        assert "Unsupported job type" in str(exc_info.value)

    def test_validation_training_change_detection(self):
        j = self.j_base.copy()
        j["type"] = "TrainingChangeDetection"
        j["specifications"] = {
            "inputs": {
                "segmentation3DPairs": [
                    {"segmentation3DA": "rdid_t0_a", "segmentation3DB": "rdid_t1_a"},
                    {"segmentation3DA": "rdid_t0_b", "segmentation3DB": "rdid_t1_b"}
                ],
                "detectorName": "qa-cdptv3-test"
            },
            "outputs": {
                "detector": "detector_rdid"
            },
            "options": {
                "epochs": 5,
                "spacing": 0.2,
                "model": "PointTransformerV3",
                "features": ["RGB", "INTENSITY"],
                "versionNumber": "1.0"
            }
        }
        job = Job(**j)
        assert isinstance(job.specifications, TrainingChangeDetectionSpecifications)
        assert len(job.specifications.inputs.segmentation_3d_pairs) == 2
        assert job.specifications.inputs.segmentation_3d_pairs[0].segmentation_3d_a == "rdid_t0_a"
        assert job.specifications.inputs.segmentation_3d_pairs[0].segmentation_3d_b == "rdid_t1_a"
        assert job.specifications.inputs.detector_name == "qa-cdptv3-test"
        assert job.specifications.outputs.detector == "detector_rdid"
        assert job.specifications.options.epochs == 5
        assert job.specifications.options.spacing == 0.2
        assert job.specifications.options.model == ChangeDetectionTrainingModel.POINT_TRANSFORMER_V3
        assert job.specifications.options.features == [ChangeDetectionPointCloudFeature.RGB, ChangeDetectionPointCloudFeature.INTENSITY]
        assert job.specifications.options.version_number == "1.0"

        # Verify camelCase serialization round-trip
        dumped = job.specifications.model_dump(by_alias=True)
        assert "segmentation3DPairs" in dumped["inputs"]
        assert "segmentation3DA" in dumped["inputs"]["segmentation3DPairs"][0]
        assert "segmentation3DB" in dumped["inputs"]["segmentation3DPairs"][0]
        assert "detectorName" in dumped["inputs"]
        assert "versionNumber" in dumped["options"]

    def test_validation_pc_conv(self):
        j = self.j_base.copy()
        j["type"] = "PointCloudConversion"
        j["specifications"] = {
            "inputs": {
                "pointCloud": "mfid"
            },
            "output": "outId"
        }
        job = Job(**j)
        assert isinstance(job.specifications, PointCloudConversionSpecifications)

    def test_validation_pc_optim(self):
        j = self.j_base.copy()
        j["type"] = "PointCloudOptimization"
        j["specifications"] = {
            "inputs": {
                "pointClouds": ["mfid"]
            },
            "output": "outId"
        }
        job = Job(**j)
        assert isinstance(job.specifications, PCOptimizationSpecifications)

    def test_validation_mesh_sampling(self):
        j = self.j_base.copy()
        j["type"] = "MeshSampling"
        j["specifications"] = {
            "inputs": {
                "meshes": ["mId"]
            },
            "output": "outId"
        }
        job = Job(**j)
        assert isinstance(job.specifications, MeshSamplingSpecifications)

    def test_validation_mesh_optimization(self):
        j = self.j_base.copy()
        j["type"] = "MeshOptimization"
        j["specifications"] = {
            "inputs": {"meshes": ["mId"]},
            "output": "outId",
            "options": {"outputFormat": "3DTiles_1.1", "outputCrs": "EPSG:4978"},
        }
        job = Job(**j)
        assert isinstance(job.specifications, MeshOptimizationSpecifications)
        assert job.model_dump(mode="json", by_alias=True)["specifications"] == j["specifications"]

    @pytest.mark.parametrize("options, serialized_options", [
        (None, None),
        ({"outputCrs": "EPSG:4978"}, {"outputFormat": None, "outputCrs": "EPSG:4978"}),
        ({"outputFormat": "3DTiles_1.1", "outputCrs": "EPSG:4978"},
         {"outputFormat": "3DTiles_1.1", "outputCrs": "EPSG:4978"}),
    ])
    def test_create_mesh_optimization_uses_correct_specifications(self, options, serialized_options):
        j = JobCreate(type=JobType.MESH_OPTIMIZATION, iTwinId="itwin",
                      specifications={"inputs": {"meshes": ["mesh"]}, "options": options})
        assert isinstance(j.specifications, MeshOptimizationSpecificationsCreate)
        assert j.get_appropriate_service() == Service.CONVERSION
        data = j.model_dump(mode="json", by_alias=True)
        assert data["specifications"] == {"inputs": {"meshes": ["mesh"]}, "options": serialized_options}

    def test_create_mesh_optimization_rejects_mesh_sampling_format(self):
        with pytest.raises(ValidationError):
            JobCreate(type=JobType.MESH_OPTIMIZATION, iTwinId="itwin", specifications={
                "inputs": {"meshes": ["mesh"]}, "options": {"outputFormat": "3DTilesGLBC"}
            })

    CREATE_SPECIFICATIONS_BY_TYPE = {
        JobType.CALIBRATION: (job_module.CalibrationSpecificationsCreate,
                              {"inputs": {"scene": "scene"}, "outputs": ["scene"]}),
        JobType.CHANGE_DETECTION: (job_module.ChangeDetectionSpecificationsCreate,
                                   {"inputs": {"model3DA": "a", "model3DB": "b"}, "outputs": ["segmentation3DA"]}),
        JobType.CONSTRAINTS: (job_module.ConstraintsSpecificationsCreate,
                              {"inputs": {"modelingReference": "reference"}, "outputs": ["addedConstraintsInfo"]}),
        JobType.EVAL_O2D: (job_module.EvalO2DSpecificationsCreate,
                           {"inputs": {"reference": "reference", "prediction": "prediction"},
                            "outputs": ["objects2D"]}),
        JobType.EVAL_O3D: (job_module.EvalO3DSpecificationsCreate,
                           {"inputs": {"reference": "reference", "prediction": "prediction"},
                            "outputs": ["objects3D"]}),
        JobType.EVAL_S2D: (job_module.EvalS2DSpecificationsCreate,
                           {"inputs": {"reference": "reference", "prediction": "prediction"},
                            "outputs": ["segmentation2D"]}),
        JobType.EVAL_S3D: (job_module.EvalS3DSpecificationsCreate,
                           {"inputs": {"reference": "reference", "prediction": "prediction"},
                            "outputs": ["segmentation3D"]}),
        JobType.EVAL_SORTHO: (job_module.EvalSOrthoSpecificationsCreate,
                              {"inputs": {"reference": "reference", "prediction": "prediction"},
                               "outputs": ["segmentation2D"]}),
        JobType.FILL_IMAGE_PROPERTIES: (job_module.FillImagePropertiesSpecificationsCreate,
                                        {"inputs": {"imageCollections": ["images"]}, "outputs": ["scene"]}),
        JobType.GAUSSIAN_SPLATS: (job_module.GaussianSplatsSpecificationsCreate,
                                  {"inputs": {"scene": "scene"}, "outputs": ["splats"]}),
        JobType.IMPORT_POINT_CLOUD: (job_module.ImportPCSpecificationsCreate,
                                     {"inputs": {"scene": "scene"}, "outputs": ["scanCollection"]}),
        JobType.OBJECTS_2D: (job_module.Objects2DSpecificationsCreate,
                             {"inputs": {"photos": "photos"}, "outputs": ["objects2D"]}),
        JobType.PRODUCTION: (job_module.ProductionSpecificationsCreate,
                             {"inputs": {"scene": "scene", "modelingReference": "reference"},
                              "outputs": {"exports": [{"format": "LAS"}]}}),
        JobType.RECONSTRUCTION: (job_module.ReconstructionSpecificationsCreate,
                                 {"inputs": {"scene": "scene"}, "outputs": {"exports": [{"format": "LAS"}]}}),
        JobType.SEGMENTATION_2D: (job_module.Segmentation2DSpecificationsCreate,
                                  {"inputs": {"photos": "photos"}, "outputs": ["segmentation2D"]}),
        JobType.SEGMENTATION_3D: (job_module.Segmentation3DSpecificationsCreate,
                                  {"inputs": {"model3D": "model"}, "outputs": ["segmentation3D"]}),
        JobType.SEGMENTATION_ORTHOPHOTO: (job_module.SegmentationOrthophotoSpecificationsCreate,
                                          {"inputs": {"orthophoto": "ortho",
                                                      "orthophotoSegmentationDetector": "detector"},
                                           "outputs": ["segmentation2D"]}),
        JobType.TILING: (job_module.TilingSpecificationsCreate,
                         {"inputs": {"scene": "scene"}, "outputs": ["modelingReference"]}),
        JobType.TOUCH_UP_IMPORT: (job_module.TouchUpImportSpecificationsCreate,
                                  {"inputs": {"modelingReference": "reference", "touchUpData": "data"},
                                   "outputs": ["importInfo"]}),
        JobType.TOUCH_UP_EXPORT: (job_module.TouchUpExportSpecificationsCreate,
                                  {"inputs": {"modelingReference": "reference"}, "outputs": ["touchUpData"]}),
        JobType.WATER_CONSTRAINTS: (job_module.WaterConstraintsSpecificationsCreate,
                                    {"inputs": {"modelingReference": "reference", "scene": "scene"},
                                     "outputs": ["constraints"]}),
        JobType.TRAINING_O2D: (job_module.TrainingO2DSpecificationsCreate,
                               {"inputs": {"objects2Ds": ["objects"], "detectorName": "detector"},
                                "outputs": ["detector"]}),
        JobType.TRAINING_S3D: (job_module.TrainingS3DSpecificationsCreate,
                               {"inputs": {"segmentations3D": ["segmentation"], "detectorName": "detector"},
                                "outputs": ["detector"]}),
        JobType.TRAINING_CHANGE_DETECTION: (job_module.TrainingChangeDetectionSpecificationsCreate,
                                            {"inputs": {"segmentation3DPairs": [{"segmentation3DA": "segmentationA",
                                                                                 "segmentation3DB": "segmentationB"}],
                                                        "detectorName": "detector"},
                                             "outputs": ["detector"]}),
        JobType.CLEARANCE_CHECKER: (job_module.ClearanceCheckerSpecificationsCreate,
                                    {"inputs": {"model3D": "model", "footprints": "footprints"},
                                     "outputs": ["clearance"]}),
        JobType.CLEARANCE_FOOTPRINT: (job_module.ClearanceFootprintSpecificationsCreate,
                                      {"inputs": {"segmentation3D": "segmentation", "objects3D": "objects"},
                                       "outputs": ["footprints"]}),
        JobType.POINT_CLOUD_CONVERSION: (job_module.PointCloudConversionSpecificationsCreate,
                                         {"inputs": {"pointCloud": "point_cloud"}}),
        JobType.POINT_CLOUD_OPTIMIZATION: (job_module.PCOptimizationSpecificationsCreate,
                                           {"inputs": {"pointClouds": ["point_cloud"]}}),
        JobType.MESH_SAMPLING: (job_module.MeshSamplingSpecificationsCreate,
                                {"inputs": {"meshes": ["mesh"]}, "options": {"outputFormat": "3DTilesGLBC"}}),
        JobType.MESH_OPTIMIZATION: (job_module.MeshOptimizationSpecificationsCreate,
                                    {"inputs": {"meshes": ["mesh"]}}),
        JobType.TILE_MAP_OPTIMIZATION: (job_module.TileMapOptimizationSpecificationsCreate,
                                        {"inputs": {"tileMaps": ["tile_map"]}}),
        JobType.VECTOR_OPTIMIZATION: (job_module.VectorOptimizationSpecificationsCreate,
                                      {"inputs": {"vectors": ["vector"]}}),
    }

    def test_create_specifications_cover_all_job_types(self):
        assert set(self.CREATE_SPECIFICATIONS_BY_TYPE) == set(JobType)
        assert set(job_module._CREATE_SPECIFICATION_MODELS) == set(JobType)

    @pytest.mark.parametrize("as_model", [False, True], ids=["dict", "model"])
    @pytest.mark.parametrize(
        "job_type, model, specifications",
        [(job_type, model, specs) for job_type, (model, specs) in CREATE_SPECIFICATIONS_BY_TYPE.items()],
        ids=lambda value: value.value if isinstance(value, JobType) else None,
    )
    def test_create_validates_specifications_by_job_type(self, job_type, model, specifications, as_model):
        value = model.model_validate(specifications) if as_model else specifications
        job = JobCreate(type=job_type, iTwinId="itwin", specifications=value)
        assert type(job.specifications) is model
        if as_model:
            assert job.specifications is value
        restored = JobCreate.model_validate_json(job.model_dump_json(by_alias=True))
        assert type(restored.specifications) is model
        assert restored.specifications == job.specifications

    @pytest.mark.parametrize("as_model", [False, True], ids=["dict", "model"])
    @pytest.mark.parametrize("job_type", [
        JobType.CALIBRATION, JobType.POINT_CLOUD_OPTIMIZATION, JobType.MESH_OPTIMIZATION, JobType.TRAINING_O2D,
    ])
    def test_create_rejects_specifications_for_another_job_type(self, as_model, job_type):
        specifications = {"inputs": {"pointCloud": "point_cloud"}}
        if as_model:
            specifications = job_module.PointCloudConversionSpecificationsCreate(**specifications)
        with pytest.raises(ValidationError) as exc_info:
            JobCreate(type=job_type, iTwinId="itwin", specifications=specifications)
        assert exc_info.value.errors()[0]["loc"][0] == "specifications"

    @pytest.mark.parametrize("job_type", [None, "UnsupportedJobType"])
    def test_create_rejects_missing_or_invalid_job_type(self, job_type):
        payload = {"iTwinId": "itwin", "specifications": {"inputs": {"meshes": ["mesh"]}}}
        if job_type is not None:
            payload["type"] = job_type
        with pytest.raises(ValidationError) as exc_info:
            JobCreate.model_validate(payload)
        assert [error["loc"] for error in exc_info.value.errors()] == [("type",)]

    def test_validation_tm_optim(self):
        j = self.j_base.copy()
        j["type"] = "TileMapOptimization"
        j["specifications"] = {
            "inputs": {
                "tileMaps": ["mId"]
            },
            "output": "outId"
        }
        job = Job(**j)
        assert isinstance(job.specifications, TileMapOptimizationSpecifications)

    def test_validation_vector_optim(self):
        j = self.j_base.copy()
        j["type"] = "VectorOptimization"
        j["specifications"] = {
            "inputs": {
                "vectors": ["vId"]
            },
            "output": "outId"
        }
        job = Job(**j)
        assert isinstance(job.specifications, VectorOptimizationSpecifications)

    # def test_validation_cs_tiler(self):
    #     j = self.j_base.copy()
    #     j["type"] = "ContextSceneTiler"
    #     j["specifications"] = {
    #         "inputs": {
    #             "scene": "vId"
    #         },
    #         "output": "outId"
    #     }
    #     job = Job(**j)
    #     assert isinstance(job.specifications, ContextSceneTilerSpecifications)

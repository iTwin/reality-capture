import contextlib
import json
import os
import threading
import time
from collections import namedtuple

import responses
from reality_capture.service.data_handler import RealityDataHandler, BucketDataHandler, _DataHandler
from unittest.mock import patch, MagicMock
import pytest
import tempfile


class FakeTokenFactory:
    @staticmethod
    def get_token() -> str:
        return "Bearer invalid"


def mock_blob(*args, **kwargs):
    if "progress_hook" in kwargs:
        kwargs["progress_hook"](50, None)  # Simulate progress update


def mock_blob_except(*args, **kwargs):
    raise Exception("this is a test")


def mock_readinto_ok(stream):
    return stream.write(b"mocked file content")


def mock_readinto_partial_except(stream):
    stream.write(b"partial")
    raise Exception("connection lost")


@pytest.fixture
def mock_container_client_default():
    with patch("azure.storage.blob.ContainerClient.from_container_url") as mock_client:
        mock_instance = MagicMock()
        mock_client.return_value = mock_instance
        yield mock_client, mock_instance


class TestDataHandler:
    container_url = "https://example.blob.core.windows.net/container"

    def test_upload_nonexistent_folder_returns_invalid_source_path(self, tmp_path, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        missing_folder = tmp_path / "missing"

        r = _DataHandler.upload_data(self.container_url, str(missing_folder), "", None)

        assert r.is_error()
        assert r.get_response_status_code() == 400
        assert r.error.error.code == "InvalidSourcePath"
        mock_client_class.assert_not_called()
        mock_client_instance.upload_blob.assert_not_called()

    def test_upload_symlink_succeeds_without_uploading(self, tmp_path, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        symlink = tmp_path / "symlink"
        symlink.write_text("target", encoding="utf-8")

        with patch("reality_capture.service.data_handler.os.path.islink", return_value=True):
            r = _DataHandler.upload_data(self.container_url, str(symlink), "", None)

        assert not r.is_error()
        assert r.get_response_status_code() == 200
        mock_client_class.assert_not_called()
        mock_client_instance.upload_blob.assert_not_called()

    def test_upload_unsupported_path_succeeds_without_uploading(self, tmp_path, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        unsupported_path = tmp_path / "unsupported"
        unsupported_path.touch()

        with patch("reality_capture.service.data_handler.os.path.isfile", return_value=False), \
                patch("reality_capture.service.data_handler.os.path.isdir", return_value=False):
            r = _DataHandler.upload_data(self.container_url, str(unsupported_path), "", None)

        assert not r.is_error()
        assert r.get_response_status_code() == 200
        mock_client_class.assert_not_called()
        mock_client_instance.upload_blob.assert_not_called()

    def test_upload_folder_skips_symlink(self, tmp_path, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        file_path = tmp_path / "file.txt"
        file_path.write_text("file", encoding="utf-8")
        symlink_path = tmp_path / "symlink.txt"
        symlink_path.write_text("target", encoding="utf-8")

        def is_symlink(path):
            return os.path.abspath(path) == os.path.abspath(symlink_path)

        with patch("reality_capture.service.data_handler.os.path.islink", side_effect=is_symlink):
            r = _DataHandler.upload_data(self.container_url, str(tmp_path), "", None)

        assert not r.is_error()
        assert r.get_response_status_code() == 200
        mock_client_class.assert_called_once()
        mock_client_instance.upload_blob.assert_called_once()
        assert mock_client_instance.upload_blob.call_args.args[0] == "file.txt"

    def test_resolve_download_path_rejects_empty_relative_path(self, tmp_path):
        with pytest.raises(ValueError, match="Invalid download path outside destination directory"):
            _DataHandler._resolve_download_path(str(tmp_path), "/")

    def test_resolve_download_path_rejects_incomparable_paths(self, tmp_path):
        with patch(
            "reality_capture.service.data_handler.os.path.commonpath",
            side_effect=ValueError("Paths don't have the same drive"),
        ):
            with pytest.raises(ValueError, match="Invalid download path outside destination directory"):
                _DataHandler._resolve_download_path(str(tmp_path), "file.txt")


class TestRealityDataHandler:
    def setup_method(self, _):
        self.ftf = FakeTokenFactory()
        self.rdh = RealityDataHandler(self.ftf)
        cf = os.path.dirname(os.path.abspath(__file__))
        self.data_folder = os.path.join(cf, "data")

    def test_set_hook(self):
        self.rdh.set_progress_hook(lambda x: True)
        self.rdh.set_progress_hook(None)

    @responses.activate
    def test_list_data_link_error(self):
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)

        r = self.rdh.list_data(rd_id)
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_list_data_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.list_blob_names.return_value = ["file1.txt", "file2.txt"]
        
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)
        
        r = self.rdh.list_data(rd_id)
        assert not r.is_error()
        assert r.get_response_status_code() == 200
        assert r.value == ['file1.txt', 'file2.txt']

    @responses.activate
    def test_list_data_exception(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.list_blob_names.side_effect = mock_blob_except

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        r = self.rdh.list_data(rd_id)
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "ListFailure"
        assert r.value is None

    @responses.activate
    def test_list_data_uses_proxy(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.list_blob_names.return_value = []

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        self.rdh.set_proxy("proxy.example.com:8080", "user", "password")
        r = self.rdh.list_data(rd_id)
        assert not r.is_error()
        assert mock_client_class.call_args.kwargs["proxies"] == {
            "https": "http://user:password@proxy.example.com:8080"
        }
        self.rdh.unset_proxy()

    @responses.activate
    def test_upload_data_missing_source_path(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        missing_path = os.path.join(self.data_folder, "does_not_exist_12345")
        r = self.rdh.upload_data(rd_id, missing_path)
        assert r.is_error()
        assert r.get_response_status_code() == 400
        assert r.error.error.code == "InvalidSourcePath"
        assert not mock_client_instance.upload_blob.called

    @responses.activate
    def test_upload_data_link_error(self):
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        r = self.rdh.upload_data(rd_id, self.data_folder)
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_upload_data_authoring_error(self):
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json={"error": {"code": "InvalidRequest",
                                      "message": "Invalid request."}},
                      status=422)
        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 422
        assert r.error.error.code == "InvalidRequest"

    @responses.activate
    def test_upload_data_interrupted(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        self.rdh.set_progress_hook(lambda x: False)
        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 499
        assert r.error.error.code == "UploadInterrupted"

    @responses.activate
    def test_upload_data_exception(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob_except

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "UploadFailure"

    @responses.activate
    def test_upload_data_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        self.rdh.set_progress_hook(None)
        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert not r.is_error()
        assert r.get_response_status_code() == 200

    @responses.activate
    def test_upload_data_reuses_and_closes_container_client(self, mock_container_client_default, tmp_path):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        for i in range(3):
            (tmp_path / f"file_{i}.txt").write_text(f"payload-{i}")

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        self.rdh.set_progress_hook(None)
        r = self.rdh.upload_data(rd_id, str(tmp_path))
        assert not r.is_error()
        assert r.get_response_status_code() == 200
        assert mock_client_class.call_count == 1
        assert mock_client_instance.upload_blob.call_count == 3
        mock_client_instance.close.assert_called_once()

        # Client is also closed when upload fails
        mock_client_class.reset_mock()
        mock_client_instance.reset_mock()
        mock_client_instance.upload_blob.side_effect = mock_blob_except
        r_fail = self.rdh.upload_data(rd_id, str(tmp_path))
        assert r_fail.is_error()
        assert r_fail.get_response_status_code() == 500
        assert mock_client_class.call_count == 1
        mock_client_instance.close.assert_called_once()

    @responses.activate
    def test_upload_data_authoring_error_end(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json={"error": {"code": "InvalidRequest",
                                      "message": "Invalid request."}},
                      status=422)

        self.rdh.set_progress_hook(None)
        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 422

    @responses.activate
    def test_upload_data_preserves_upload_error_when_authoring_reset_fails(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob_except

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json={"error": {"code": "InvalidRequest", "message": "Invalid request."}},
                      status=422)

        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "UploadFailure"

    @responses.activate
    def test_upload_data_resets_authoring_on_unexpected_exception(self):
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        with patch("reality_capture.service.data_handler._DataHandler.upload_data", side_effect=RuntimeError("boom")):
            with pytest.raises(RuntimeError, match="boom"):
                self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")

        patch_calls = [c for c in responses.calls if c.request.method == "PATCH"]
        assert len(patch_calls) == 2
        assert json.loads(patch_calls[0].request.body) == {"authoring": True}
        assert json.loads(patch_calls[1].request.body) == {"authoring": False}

    @responses.activate
    def test_upload_data_preserves_failure_when_authoring_reset_raises(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob_except

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      body=RuntimeError("token refresh failed"))

        r = self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "UploadFailure"

    @responses.activate
    def test_upload_data_propagates_authoring_reset_exception_when_upload_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      body=RuntimeError("token refresh failed"))

        with pytest.raises(RuntimeError, match="token refresh failed"):
            self.rdh.upload_data(rd_id, f"{self.data_folder}/reality_data_read_access_200.json")

    @responses.activate
    def test_download_data_link_error(self):
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_download_data_interrupted(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.download_blob.side_effect = mock_blob
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        self.rdh.set_progress_hook(lambda x: False)
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
        assert r.is_error()
        assert r.get_response_status_code() == 499
        assert r.error.error.code == "DownloadInterrupted"

    @responses.activate
    def test_download_data_exception(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.download_blob.side_effect = mock_blob_except
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "DownloadFailure"

    @responses.activate
    def test_download_data_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_ok
        mock_client_instance.download_blob.return_value = mock_stream

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert not r.is_error()
            assert r.get_response_status_code() == 200
            with open(os.path.join(tmp_dir, "a.txt"), "rb") as f:
                assert f.read() == b"mocked file content"

    @responses.activate
    def test_download_data_prefix_filtering_and_boundary(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [
            MyBlob("dir/a.txt", 10),
            MyBlob("dir/sub/b.txt", 10),
            MyBlob("dir/sub/b2.txt", 10),
            MyBlob("dir2/c.txt", 10),
        ]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_ok
        mock_client_instance.download_blob.return_value = mock_stream

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            os.makedirs(os.path.join(tmp_dir, "sub"))
            r = self.rdh.download_data(rd_id, tmp_dir, "dir")
            assert not r.is_error()
            mock_client_instance.list_blobs.assert_called_once_with(name_starts_with="dir")
            assert os.path.exists(os.path.join(tmp_dir, "a.txt"))
            assert os.path.exists(os.path.join(tmp_dir, "sub", "b.txt"))
            assert os.path.exists(os.path.join(tmp_dir, "sub", "b2.txt"))
            assert not os.path.exists(os.path.join(tmp_dir, "c.txt"))
            assert not os.path.exists(os.path.join(tmp_dir, "2", "c.txt"))

    @responses.activate
    def test_download_data_exact_file_and_trailing_slash_prefix(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_ok
        mock_client_instance.download_blob.return_value = mock_stream

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        # Exact single file should not match sibling with same prefix
        mock_client_instance.list_blobs.return_value = [
            MyBlob("dir/file.txt", 10),
            MyBlob("dir/file.txt.bak", 10),
        ]
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir, "dir/file.txt")
            assert not r.is_error()
            mock_client_instance.list_blobs.assert_called_with(name_starts_with="dir/file.txt")
            assert os.path.exists(os.path.join(tmp_dir, "file.txt"))
            assert not os.path.exists(os.path.join(tmp_dir, ".bak"))

        # Trailing slash should only match blobs inside the folder
        mock_client_instance.list_blobs.return_value = [
            MyBlob("dir", 10),
            MyBlob("dir/a.txt", 10),
            MyBlob("dir2/b.txt", 10),
        ]
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir, "dir/")
            assert not r.is_error()
            mock_client_instance.list_blobs.assert_called_with(name_starts_with="dir/")
            assert os.path.exists(os.path.join(tmp_dir, "a.txt"))
            assert not os.path.exists(os.path.join(tmp_dir, "dir"))
            assert not os.path.exists(os.path.join(tmp_dir, "b.txt"))

    @responses.activate
    def test_download_data_rejects_path_traversal(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        for malicious_name in ["../escape.txt", "sub/../../escape.txt", "..\\escape.txt"]:
            mock_client_instance.list_blobs.return_value = [MyBlob(malicious_name, 10)]
            mock_client_instance.download_blob.reset_mock()
            with tempfile.TemporaryDirectory() as tmp_dir:
                dst = os.path.join(tmp_dir, "nested")
                os.makedirs(dst)
                r = self.rdh.download_data(rd_id, dst)
                assert r.is_error()
                assert r.get_response_status_code() == 500
                assert r.error.error.code == "DownloadFailure"
                assert not mock_client_instance.download_blob.called
                assert not os.path.exists(os.path.join(tmp_dir, "escape.txt"))

    @responses.activate
    def test_download_data_allows_double_dot_filename(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("..hidden.txt", 10)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_ok
        mock_client_instance.download_blob.return_value = mock_stream

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert not r.is_error()
            assert os.path.exists(os.path.join(tmp_dir, "..hidden.txt"))

    @responses.activate
    def test_download_data_rejects_in_destination_symlink(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            real_dir = os.path.join(tmp_dir, "real")
            os.makedirs(real_dir)
            target_file = os.path.join(real_dir, "target.txt")
            with open(target_file, "w") as f:
                f.write("original")

            link_dir = os.path.join(tmp_dir, "alias_dir")
            try:
                os.symlink(real_dir, link_dir, target_is_directory=True)
            except OSError:
                import _winapi
                _winapi.CreateJunction(real_dir, link_dir)

            mock_client_instance.list_blobs.return_value = [MyBlob("alias_dir/target.txt", 10)]
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert r.is_error()
            assert r.get_response_status_code() == 500
            assert r.error.error.code == "DownloadFailure"
            assert not mock_client_instance.download_blob.called
            with open(target_file, "r") as f:
                assert f.read() == "original"

            # Also test leaf file symlink pointing inside dst when supported
            alias_file = os.path.join(tmp_dir, "alias.txt")
            try:
                os.symlink(target_file, alias_file)
            except OSError:
                return
            mock_client_instance.list_blobs.return_value = [MyBlob("alias.txt", 10)]
            r2 = self.rdh.download_data(rd_id, tmp_dir)
            assert r2.is_error()
            assert r2.get_response_status_code() == 500
            assert r2.error.error.code == "DownloadFailure"
            assert not mock_client_instance.download_blob.called
            with open(target_file, "r") as f:
                assert f.read() == "original"

    @responses.activate
    def test_download_data_rejects_normalized_destination_collision(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a\\b.txt", 4), MyBlob("a/b.txt", 4)]

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert r.is_error()
            assert r.get_response_status_code() == 500
            assert r.error.error.code == "DownloadFailure"
            assert not mock_client_instance.download_blob.called

    @responses.activate
    def test_download_data_rejects_case_collision_on_darwin(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("File.txt", 4), MyBlob("file.txt", 4)]

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir, patch("reality_capture.service.data_handler.sys.platform", "darwin"):
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert r.is_error()
            assert r.get_response_status_code() == 500
            assert r.error.error.code == "DownloadFailure"
            assert not mock_client_instance.download_blob.called

    @responses.activate
    def test_upload_zero_byte_file_with_progress_hook(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default

        def mock_zero_upload(*args, **kwargs):
            if "progress_hook" in kwargs and kwargs["progress_hook"] is not None:
                kwargs["progress_hook"](0, 0)

        mock_client_instance.upload_blob.side_effect = mock_zero_upload

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        with open(f"{self.data_folder}/reality_data_get_200.json", 'r') as payload_data:
            pl_author = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)
        responses.add(responses.PATCH,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}',
                      json=pl_author, status=200)

        reported = []
        self.rdh.set_progress_hook(lambda pct: (reported.append(pct), True)[1])
        with tempfile.TemporaryDirectory() as tmp_dir:
            empty_file = os.path.join(tmp_dir, "empty.txt")
            open(empty_file, "wb").close()
            r = self.rdh.upload_data(rd_id, empty_file)
        assert not r.is_error()
        assert r.get_response_status_code() == 200
        assert reported == [100.0]

    @responses.activate
    def test_download_zero_byte_blob_with_progress_hook(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("empty.txt", 0)]

        def mock_zero_download(*args, **kwargs):
            if "progress_hook" in kwargs and kwargs["progress_hook"] is not None:
                kwargs["progress_hook"](0, 0)
            mock_stream = MagicMock()
            mock_stream.readinto.return_value = 0
            return mock_stream

        mock_client_instance.download_blob.side_effect = mock_zero_download

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        reported = []
        self.rdh.set_progress_hook(lambda pct: (reported.append(pct), True)[1])
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert not r.is_error()
            assert r.get_response_status_code() == 200
            assert os.path.exists(os.path.join(tmp_dir, "empty.txt"))
        assert reported == [100.0]

    @responses.activate
    def test_download_data_partial_file_removed(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_partial_except
        mock_client_instance.download_blob.return_value = mock_stream

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/readaccess',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.rdh.download_data(rd_id, tmp_dir)
            assert r.is_error()
            assert r.get_response_status_code() == 500
            assert r.error.error.code == "DownloadFailure"
            assert not os.path.exists(os.path.join(tmp_dir, "a.txt"))

    @responses.activate
    def test_delete_data_link_error(self):
        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)

        r = self.rdh.delete_data(rd_id, ["a.txt"])
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_delete_bucket_fail(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.delete_blob.side_effect = mock_blob_except

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)

        r = self.rdh.delete_data(rd_id, ["a.txt"])
        assert r.is_error()
        assert r.get_response_status_code() == 400

    @responses.activate
    def test_delete_bucket_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.delete_blob = mock_blob

        rd_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/reality_data_read_access_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-management/reality-data/{rd_id}/writeaccess',
                      json=payload, status=200)

        r = self.rdh.delete_data(rd_id, ["a.txt"])
        assert not r.is_error()
        assert r.get_response_status_code() == 204


class TestBucketDataHandler:
    def setup_method(self, _):
        self.ftf = FakeTokenFactory()
        self.bdh = BucketDataHandler(self.ftf)
        cf = os.path.dirname(os.path.abspath(__file__))
        self.data_folder = os.path.join(cf, "data")

    def test_set_hook(self):
        self.bdh.set_progress_hook(lambda x: True)
        self.bdh.set_progress_hook(None)

    @responses.activate
    def test_list_bucket_link_error(self):
        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)

        r = self.bdh.list_data(itwin_id)
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_list_bucket_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.list_blob_names.return_value = ["file1.txt", "file2.txt"]

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        r = self.bdh.list_data(itwin_id)
        assert not r.is_error()
        assert r.get_response_status_code() == 200
        assert r.value == ['file1.txt', 'file2.txt']

    @responses.activate
    def test_list_bucket_exception(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.list_blob_names.side_effect = mock_blob_except

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        r = self.bdh.list_data(itwin_id)
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "ListFailure"
        assert r.value is None

    @responses.activate
    def test_upload_bucket_uses_proxy(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        self.bdh.set_proxy("proxy.example.com:8080", "user", "password")
        r = self.bdh.upload_data(itwin_id, os.path.join(self.data_folder, "bucket_get_200.json"))
        assert not r.is_error()
        assert mock_client_class.call_args.kwargs["proxies"] == {
            "https": "http://user:password@proxy.example.com:8080"
        }

        self.bdh.unset_proxy()
        self.bdh.list_data(itwin_id)
        assert mock_client_class.call_args.kwargs["proxies"] == {}

    @responses.activate
    def test_upload_bucket_missing_source_path(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        missing_path = os.path.join(self.data_folder, "does_not_exist_12345")
        r = self.bdh.upload_data(itwin_id, missing_path)
        assert r.is_error()
        assert r.get_response_status_code() == 400
        assert r.error.error.code == "InvalidSourcePath"
        assert not mock_client_instance.upload_blob.called

    @responses.activate
    def test_upload_bucket_link_error(self):
        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        r = self.bdh.upload_data(itwin_id, self.data_folder)
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_upload_bucket_interrupted(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        self.bdh.set_progress_hook(lambda x: False)
        r = self.bdh.upload_data(itwin_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert r.is_error()
        assert r.get_response_status_code() == 499
        assert r.error.error.code == "UploadInterrupted"

    @responses.activate
    def test_upload_bucket_exception(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob_except

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        r = self.bdh.upload_data(itwin_id, f"{self.data_folder}")
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "UploadFailure"

    @responses.activate
    def test_upload_bucket_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.upload_blob.side_effect = mock_blob

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        self.bdh.set_progress_hook(None)
        r = self.bdh.upload_data(itwin_id, f"{self.data_folder}/reality_data_read_access_200.json")
        assert not r.is_error()
        assert r.get_response_status_code() == 200

    @responses.activate
    def test_download_bucket_link_error(self):
        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.bdh.download_data(itwin_id, tmp_dir)
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_download_bucket_interrupted(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.download_blob.side_effect = mock_blob
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        self.bdh.set_progress_hook(lambda x: False)
        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.bdh.download_data(itwin_id, tmp_dir)
        assert r.is_error()
        assert r.get_response_status_code() == 499
        assert r.error.error.code == "DownloadInterrupted"

    @responses.activate
    def test_download_bucket_exception(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.download_blob.side_effect = mock_blob_except
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.bdh.download_data(itwin_id, tmp_dir)
        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "DownloadFailure"

    @responses.activate
    def test_download_bucket_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_ok
        mock_client_instance.download_blob.return_value = mock_stream

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.bdh.download_data(itwin_id, tmp_dir)
            assert not r.is_error()
            assert r.get_response_status_code() == 200
            with open(os.path.join(tmp_dir, "a.txt"), "rb") as f:
                assert f.read() == b"mocked file content"

    @responses.activate
    def test_download_bucket_partial_file_removed(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("a.txt", 100)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_partial_except
        mock_client_instance.download_blob.return_value = mock_stream

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        with tempfile.TemporaryDirectory() as tmp_dir:
            r = self.bdh.download_data(itwin_id, tmp_dir)
            assert r.is_error()
            assert r.get_response_status_code() == 500
            assert r.error.error.code == "DownloadFailure"
            assert not os.path.exists(os.path.join(tmp_dir, "a.txt"))

    @responses.activate
    def test_delete_bucket_link_error(self):
        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json={"error": {"code": "HeaderNotFound",
                                      "message": "Header Authorization was not found in the request. Access denied."}},
                      status=401)

        r = self.bdh.delete_data(itwin_id, ["a.txt"])
        assert r.is_error()
        assert r.get_response_status_code() == 401
        assert r.error.error.code == "HeaderNotFound"

    @responses.activate
    def test_delete_bucket_fail(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.delete_blob.side_effect = mock_blob_except

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        r = self.bdh.delete_data(itwin_id, ["a.txt"])
        assert r.is_error()
        assert r.get_response_status_code() == 400

    @responses.activate
    def test_delete_bucket_ok(self, mock_container_client_default):
        mock_client_class, mock_client_instance = mock_container_client_default
        mock_client_instance.delete_blob = mock_blob

        itwin_id = "d91751e9-9a24-417a-a29c-071c0dca33f0"
        with open(f"{self.data_folder}/bucket_get_200.json", 'r') as payload_data:
            payload = json.load(payload_data)
        responses.add(responses.GET,
                      f'https://api.bentley.com/reality-modeling/itwins/{itwin_id}/bucket',
                      json=payload, status=200)

        r = self.bdh.delete_data(itwin_id, ["a.txt"])
        assert not r.is_error()
        assert r.get_response_status_code() == 204


class TestDataHandlerConcurrency:
    def test_concurrency_bounds_cap_total_connections(self):
        assert _DataHandler._get_nb_threads([]) == 0
        assert _DataHandler._get_nb_threads([("a", 10)]) == 1
        assert _DataHandler._get_blob_concurrency(1) == 16

        four_files = [(f"f{i}", 10) for i in range(4)]
        nb_4 = _DataHandler._get_nb_threads(four_files)
        assert nb_4 == 4
        assert _DataHandler._get_blob_concurrency(nb_4) == 8
        assert nb_4 * _DataHandler._get_blob_concurrency(nb_4) <= 32

        many_small = [(f"f{i}", 10) for i in range(3000)]
        nb_many = _DataHandler._get_nb_threads(many_small)
        assert nb_many == 32
        assert _DataHandler._get_blob_concurrency(nb_many) == 1
        assert nb_many * _DataHandler._get_blob_concurrency(nb_many) <= 32

    def test_upload_data_coordinates_max_concurrency_and_fails_fast(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        for i in range(20):
            (tmp_path / f"f_{i:02d}.txt").write_text("data")

        seen_concurrency = []
        started = 0
        lock = threading.Lock()

        def upload_side_effect(*args, **kwargs):
            nonlocal started
            with lock:
                idx = started
                started += 1
                seen_concurrency.append(kwargs["max_concurrency"])
            if idx == 1:
                raise RuntimeError("upload boom")
            time.sleep(0.02)

        mock_client_instance.upload_blob.side_effect = upload_side_effect
        r = _DataHandler.upload_data("https://example.invalid/container", str(tmp_path), "", None)

        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "UploadFailure"
        # 20 small files -> 4 threads -> max_concurrency = 32 // 4 = 8
        assert all(c == 8 for c in seen_concurrency)
        # Fail-fast: remaining queued files are not started after the first error
        assert started < 20

    def test_download_data_coordinates_max_concurrency_and_fails_fast(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob(f"b_{i:02d}.txt", 4) for i in range(20)]

        seen_concurrency = []
        started = 0
        lock = threading.Lock()

        def download_side_effect(*args, **kwargs):
            nonlocal started
            with lock:
                idx = started
                started += 1
                seen_concurrency.append(kwargs["max_concurrency"])
            if idx == 1:
                raise RuntimeError("download boom")
            time.sleep(0.02)
            stream = MagicMock()
            stream.readinto.side_effect = mock_readinto_ok
            return stream

        mock_client_instance.download_blob.side_effect = download_side_effect
        r = _DataHandler.download_data("https://example.invalid/container", str(tmp_path), "", None)

        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "DownloadFailure"
        assert all(c == 8 for c in seen_concurrency)
        assert started < 20

    def test_progress_tracking_handles_retry_byte_resets(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        data_file = tmp_path / "retry.bin"
        data_file.write_bytes(b"x" * 100)

        upload_percentages = []

        def upload_with_retry(*args, **kwargs):
            hook = kwargs["progress_hook"]
            hook(50, 100)
            hook(20, 100)  # simulated retry reset
            hook(100, 100)

        mock_client_instance.upload_blob.side_effect = upload_with_retry
        r_up = _DataHandler.upload_data(
            "https://example.invalid/container",
            str(data_file),
            "",
            lambda p: upload_percentages.append(p) or True,
        )
        assert not r_up.is_error()
        assert upload_percentages == [50.0, 20.0, 100.0]

        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("retry.bin", 100)]
        download_percentages = []

        def download_with_retry(*args, **kwargs):
            hook = kwargs["progress_hook"]
            stream = MagicMock()

            def readinto(f):
                hook(60, 100)
                hook(10, 100)  # simulated retry reset
                hook(100, 100)
                return f.write(b"x" * 100)

            stream.readinto.side_effect = readinto
            return stream

        mock_client_instance.download_blob.side_effect = download_with_retry
        dst_dir = tmp_path / "dl"
        dst_dir.mkdir()
        r_dl = _DataHandler.download_data(
            "https://example.invalid/container",
            str(dst_dir),
            "",
            lambda p: download_percentages.append(p) or True,
        )
        assert not r_dl.is_error()
        assert download_percentages == [60.0, 10.0, 100.0]

    def test_cooperative_cancellation_stops_sibling_workers(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        for i in range(4):
            (tmp_path / f"f_{i}.bin").write_bytes(b"a" * 100)

        hook_calls = 0
        barrier = threading.Barrier(2, timeout=2.0)

        def progress_hook(_pct):
            nonlocal hook_calls
            hook_calls += 1
            return False

        def upload_side_effect(*args, **kwargs):
            hook = kwargs["progress_hook"]
            with contextlib.suppress(threading.BrokenBarrierError):
                barrier.wait()
            hook(50, 100)

        mock_client_instance.upload_blob.side_effect = upload_side_effect
        r = _DataHandler.upload_data("https://example.invalid/container", str(tmp_path), "", progress_hook)

        assert r.is_error()
        assert r.get_response_status_code() == 499
        assert r.error.error.code == "UploadInterrupted"
        # Once progress_hook returns False, sibling workers observe cancel_event without calling progress_hook again
        assert hook_calls == 1

    def test_download_preserves_existing_file_on_failure_and_leaves_no_tmp(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        existing_file = tmp_path / "existing.bin"
        existing_file.write_bytes(b"original-content")

        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("existing.bin", 100)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = mock_readinto_partial_except
        mock_client_instance.download_blob.return_value = mock_stream

        r = _DataHandler.download_data("https://example.invalid/container", str(tmp_path), "", None)

        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "DownloadFailure"
        assert existing_file.read_bytes() == b"original-content"
        assert os.listdir(tmp_path) == ["existing.bin"]

    def test_zero_byte_fallback_reports_100_and_supports_cancellation(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        empty_file = tmp_path / "empty.bin"
        empty_file.write_bytes(b"")

        mock_client_instance.upload_blob.side_effect = lambda *args, **kwargs: None
        reported = []
        r_ok = _DataHandler.upload_data(
            "https://example.invalid/container",
            str(empty_file),
            "",
            lambda p: reported.append(p) or True,
        )
        assert not r_ok.is_error()
        assert reported == [100.0]

        r_cancel = _DataHandler.upload_data(
            "https://example.invalid/container",
            str(empty_file),
            "",
            lambda _p: False,
        )
        assert r_cancel.is_error()
        assert r_cancel.get_response_status_code() == 499
        assert r_cancel.error.error.code == "UploadInterrupted"

        # 0-byte download fallback (success and cancellation)
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("empty.bin", 0)]
        mock_stream = MagicMock()
        mock_stream.readinto.side_effect = lambda f: f.write(b"")
        mock_client_instance.download_blob.return_value = mock_stream

        dl_dir = tmp_path / "dl_empty"
        dl_dir.mkdir()
        dl_reported = []
        r_dl_ok = _DataHandler.download_data(
            "https://example.invalid/container",
            str(dl_dir),
            "",
            lambda p: dl_reported.append(p) or True,
        )
        assert not r_dl_ok.is_error()
        assert dl_reported == [100.0]

        dl_cancel_dir = tmp_path / "dl_empty_cancel"
        dl_cancel_dir.mkdir()
        r_dl_cancel = _DataHandler.download_data(
            "https://example.invalid/container",
            str(dl_cancel_dir),
            "",
            lambda _p: False,
        )
        assert r_dl_cancel.is_error()
        assert r_dl_cancel.get_response_status_code() == 499
        assert r_dl_cancel.error.error.code == "DownloadInterrupted"
        assert os.listdir(dl_cancel_dir) == []

    def test_download_cooperative_cancellation_stops_sibling_workers(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob(f"b_{i}.bin", 100) for i in range(4)]

        hook_calls = 0
        barrier = threading.Barrier(2, timeout=2.0)

        def progress_hook(_pct):
            nonlocal hook_calls
            hook_calls += 1
            return False

        def download_side_effect(*args, **kwargs):
            hook = kwargs["progress_hook"]
            stream = MagicMock()

            def readinto(f):
                with contextlib.suppress(threading.BrokenBarrierError):
                    barrier.wait()
                f.write(b"partial")
                hook(50, 100)

            stream.readinto.side_effect = readinto
            return stream

        mock_client_instance.download_blob.side_effect = download_side_effect
        r = _DataHandler.download_data("https://example.invalid/container", str(tmp_path), "", progress_hook)

        assert r.is_error()
        assert r.get_response_status_code() == 499
        assert r.error.error.code == "DownloadInterrupted"
        assert hook_calls == 1
        assert os.listdir(tmp_path) == []

    def test_empty_upload_and_download_succeed_without_transfers(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        mock_client_instance.list_blobs.return_value = []

        r_up = _DataHandler.upload_data("https://example.invalid/container", str(tmp_path), "", None)
        assert not r_up.is_error()
        assert r_up.get_response_status_code() == 200
        assert not mock_client_instance.upload_blob.called

        r_dl = _DataHandler.download_data("https://example.invalid/container", str(tmp_path), "", None)
        assert not r_dl.is_error()
        assert r_dl.get_response_status_code() == 200
        assert not mock_client_instance.download_blob.called

    def test_download_discards_temp_file_if_cancelled_before_rename(self, mock_container_client_default, tmp_path):
        _, mock_client_instance = mock_container_client_default
        MyBlob = namedtuple("MyBlob", ["name", "size"])
        mock_client_instance.list_blobs.return_value = [MyBlob("fail.bin", 10), MyBlob("late.bin", 10)]

        failed_event = threading.Event()

        def download_side_effect(blob_name, *args, **kwargs):
            stream = MagicMock()
            if blob_name == "fail.bin":
                def fail_readinto(f):
                    f.write(b"x")
                    failed_event.set()
                    raise RuntimeError("boom")
                stream.readinto.side_effect = fail_readinto
            else:
                def late_readinto(f):
                    failed_event.wait(timeout=2.0)
                    time.sleep(0.02)
                    return f.write(b"late-data")
                stream.readinto.side_effect = late_readinto
            return stream

        mock_client_instance.download_blob.side_effect = download_side_effect
        r = _DataHandler.download_data("https://example.invalid/container", str(tmp_path), "", None)

        assert r.is_error()
        assert r.get_response_status_code() == 500
        assert r.error.error.code == "DownloadFailure"
        assert os.listdir(tmp_path) == []





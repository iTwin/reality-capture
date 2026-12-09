import contextlib
import os.path
import posixpath
import sys
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Optional
from reality_capture.service.error import DetailedErrorResponse, DetailedError, Error
from reality_capture.service.response import Response
from reality_capture.service.service import RealityCaptureService
from reality_capture.service.reality_data import RealityDataUpdate, RealityData, ContainerDetails
from reality_capture.service.bucket import BucketResponse
from azure.storage.blob import ContainerClient


class _DataHandler:
    @staticmethod
    def _validate_source_path(src: str) -> Optional[Response[None]]:
        if not os.path.lexists(src):
            de = DetailedErrorResponse(error={"code": "InvalidSourcePath",
                                              "message": f"Source path does not exist: {src}"})
            return Response(400, de, None)
        return None

    @staticmethod
    def _get_files_and_sizes(path: str) -> list[(str, int)]:
        if not os.path.exists(path):
            return []
        if os.path.islink(path):
                return []
        if not os.path.isfile(path) and not os.path.isdir(path):
            return []
        if os.path.isfile(path):
            return [(os.path.basename(path), os.path.getsize(path))]

        # We are handling a directory, we will return all the files in the directory recursively
        files_tuple = []
        for dp, _, filenames in os.walk(path):
            for filename in filenames:
                file_path = os.path.join(dp, filename)
                size_path = file_path
                if os.path.islink(file_path):
                    continue  # Discard symlinks for security reasons
                # Blob names always use "/", whatever the local OS separator is
                rel_path = os.path.relpath(file_path, path).replace(os.sep, "/")
                files_tuple.append((rel_path, os.path.getsize(size_path)))
        return files_tuple

    @staticmethod
    def _get_nb_threads(files: list[(str, int)]) -> int:
        if not files:
            return 0
        size_threshold = 5 * 1024 * 1024  # 5mb
        nb_small_files = sum(size <= size_threshold for _, size in files)
        return min(len(files), 32, 4 + nb_small_files // 100)  # control number of threads considering quantity of files

    @staticmethod
    def _get_blob_concurrency(nb_threads: int) -> int:
        return min(16, max(1, 32 // max(1, nb_threads)))

    @staticmethod
    def _run_with_concurrency(
        items: list,
        nb_threads: int,
        worker: Callable,
        cancel_event: Optional[threading.Event] = None,
    ) -> None:
        if not items:
            return
        max_workers = max(1, min(nb_threads, len(items)))
        item_iter = iter(items)
        iter_lock = threading.Lock()
        first_error: list[BaseException] = []

        def _worker_loop() -> None:
            while True:
                if cancel_event is not None and cancel_event.is_set():
                    return
                with iter_lock:
                    if first_error or (cancel_event is not None and cancel_event.is_set()):
                        return
                    try:
                        item = next(item_iter)
                    except StopIteration:
                        return
                try:
                    worker(item)
                except BaseException as exc:
                    if cancel_event is not None:
                        cancel_event.set()
                    with iter_lock:
                        if not first_error:
                            first_error.append(exc)
                    return

        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = [executor.submit(_worker_loop) for _ in range(max_workers)]
            for future in futures:
                future.result()
        if first_error:
            raise first_error[0]

    @staticmethod
    def _matches_prefix(blob_name: str, src: str) -> bool:
        if not src:
            return True
        if src.endswith("/"):
            return blob_name.startswith(src)
        return blob_name == src or blob_name.startswith(f"{src}/")

    @staticmethod
    def _resolve_download_path(
        dst: str,
        rel_path: str,
        base_dir: Optional[str] = None,
        checked_paths: Optional[set] = None,
    ) -> str:
        base_dir = base_dir if base_dir is not None else os.path.realpath(dst)
        normalized_rel = rel_path.replace("\\", "/").strip("/")
        if not normalized_rel:
            raise ValueError(f"Invalid download path outside destination directory: {rel_path}")
        candidate = os.path.normpath(os.path.join(base_dir, *normalized_rel.split("/")))
        try:
            common = os.path.commonpath([base_dir, candidate])
        except ValueError as e:
            raise ValueError(f"Invalid download path outside destination directory: {rel_path}") from e
        if common != base_dir or candidate == base_dir:
            raise ValueError(f"Invalid download path outside destination directory: {rel_path}")
        rel_to_base = os.path.relpath(candidate, base_dir)
        current = base_dir
        for segment in rel_to_base.split(os.sep):
            current = os.path.join(current, segment)
            if checked_paths is not None and current in checked_paths:
                continue
            if not os.path.lexists(current):
                break
            if os.path.islink(current) or (hasattr(os.path, "isjunction") and os.path.isjunction(current)):
                raise ValueError(f"Invalid download path traverses a symbolic link: {rel_path}")
            if checked_paths is not None:
                checked_paths.add(current)
        return candidate

    @staticmethod
    def download_data(container_url: str, dst: str, src: str, progress_hook, proxies: Optional[dict] = None):
        sas_uri = container_url
        with contextlib.closing(ContainerClient.from_container_url(sas_uri, proxies=proxies)) as client:
            blobs_tuple = [
                (blob.name, blob.size)
                for blob in client.list_blobs(name_starts_with=src or None)
                if _DataHandler._matches_prefix(blob.name, src)
            ]
            nb_threads = _DataHandler._get_nb_threads(blobs_tuple)
            blob_concurrency = _DataHandler._get_blob_concurrency(nb_threads)

            total_size = sum(n for _, n in blobs_tuple)
            progress_lock = threading.Lock()
            cancel_event = threading.Event()
            interrupted = False
            transferred_bytes = 0

            def _download_blob(blob_entry):
                nonlocal interrupted, transferred_bytes
                blob_name, blob_size, download_file_path = blob_entry
                file_loaded = 0
                reported_progress = False

                def _download_callback(current, _):
                    nonlocal file_loaded, interrupted, reported_progress, transferred_bytes
                    with progress_lock:
                        if cancel_event.is_set():
                            if interrupted:
                                raise InterruptedError("Download interrupted by callback function")
                            raise RuntimeError("Download cancelled")
                        reported_progress = True
                        delta = current - file_loaded
                        file_loaded = current
                        transferred_bytes += delta
                        percentage = (
                            min(100.0, max(0.0, (transferred_bytes / total_size) * 100.0))
                            if total_size > 0
                            else 100.0
                        )
                        if progress_hook is not None and not progress_hook(percentage):
                            interrupted = True
                            cancel_event.set()
                            raise InterruptedError("Download interrupted by callback function")

                if cancel_event.is_set():
                    if interrupted:
                        raise InterruptedError("Download interrupted by callback function")
                    return

                downloader = client.download_blob(
                    blob_name,
                    connection_timeout=60,
                    max_concurrency=blob_concurrency,
                    retry_total=20,
                    retry_connect=10,
                    progress_hook=_download_callback,
                )

                os.makedirs(os.path.dirname(download_file_path), exist_ok=True)
                temp_path = f"{download_file_path}.{uuid.uuid4().hex}.tmp"

                try:
                    with open(temp_path, "wb") as file:
                        downloader.readinto(file)
                    if cancel_event.is_set():
                        if interrupted:
                            raise InterruptedError("Download interrupted by callback function")
                        raise RuntimeError("Download cancelled")
                    if not reported_progress and total_size == 0 and progress_hook is not None:
                        with progress_lock:
                            if not cancel_event.is_set() and not progress_hook(100.0):
                                interrupted = True
                                cancel_event.set()
                                raise InterruptedError("Download interrupted by callback function")
                    os.replace(temp_path, download_file_path)
                except BaseException:
                    with contextlib.suppress(OSError):
                        os.remove(temp_path)
                    raise
                with progress_lock:
                    transferred_bytes += blob_size - file_loaded

            try:
                base_dir = os.path.realpath(dst)
                checked_paths = set()
                resolved_blobs = []
                seen_destinations = set()
                for blob_name, blob_size in blobs_tuple:
                    rel_path = blob_name.removeprefix(src) if src != blob_name else posixpath.basename(src)
                    download_file_path = _DataHandler._resolve_download_path(dst, rel_path, base_dir, checked_paths)
                    dest_key = (
                        download_file_path.casefold()
                        if sys.platform in ("win32", "darwin")
                        else download_file_path
                    )
                    if dest_key in seen_destinations:
                        raise ValueError(f"Duplicate download destination path: {download_file_path}")
                    seen_destinations.add(dest_key)
                    resolved_blobs.append((blob_name, blob_size, download_file_path))

                _DataHandler._run_with_concurrency(resolved_blobs, nb_threads, _download_blob, cancel_event)
            except InterruptedError as _:
                de = DetailedErrorResponse(error={"code": "DownloadInterrupted",
                                                  "message": "Download was interrupted by user."})
                return Response(499, de, None)
            except Exception as e:
                if interrupted:
                    de = DetailedErrorResponse(error={"code": "DownloadInterrupted",
                                                      "message": "Download was interrupted by user."})
                    return Response(499, de, None)
                de = DetailedErrorResponse(error={"code": "DownloadFailure",
                                                  "message": f"Download failed: {e}."})
                return Response(500, de, None)
        return Response(200, None, None)

    @staticmethod
    def upload_data(container_url, src: str, reality_data_dst: str, progress_hook, proxies: Optional[dict] = None):
        validation_error = _DataHandler._validate_source_path(src)
        if validation_error is not None:
            return validation_error
        is_dir = os.path.isdir(src)
        files = _DataHandler._get_files_and_sizes(src)
        nb_threads = _DataHandler._get_nb_threads(files)
        blob_concurrency = _DataHandler._get_blob_concurrency(nb_threads)
        total_size = sum(size for _, size in files)
        progress_lock = threading.Lock()
        cancel_event = threading.Event()
        interrupted = False
        transferred_bytes = 0
        sas_uri = container_url

        try:
            with contextlib.closing(ContainerClient.from_container_url(sas_uri, proxies=proxies)) as client:
                def _upload_file(file_tuple):
                    nonlocal interrupted, transferred_bytes
                    file_name, file_size = file_tuple
                    file_loaded = 0
                    reported_progress = False

                    def _upload_callback(current, _):
                        nonlocal file_loaded, interrupted, reported_progress, transferred_bytes
                        with progress_lock:
                            if cancel_event.is_set():
                                if interrupted:
                                    raise InterruptedError("Upload interrupted by callback function")
                                raise RuntimeError("Upload cancelled")
                            reported_progress = True
                            delta = current - file_loaded
                            file_loaded = current
                            transferred_bytes += delta
                            percentage = (
                                min(100.0, max(0.0, (transferred_bytes / total_size) * 100.0))
                                if total_size > 0
                                else 100.0
                            )
                            if progress_hook is not None and not progress_hook(percentage):
                                interrupted = True
                                cancel_event.set()
                                raise InterruptedError("Upload interrupted by callback function")

                    if cancel_event.is_set():
                        if interrupted:
                            raise InterruptedError("Upload interrupted by callback function")
                        return

                    file_path = os.path.join(src, file_name) if is_dir else src
                    with open(file_path, "rb") as data:
                        client.upload_blob(
                            posixpath.join(reality_data_dst, file_name),
                            data,
                            connection_timeout=60,
                            max_concurrency=blob_concurrency,
                            retry_total=20,
                            retry_connect=10,
                            progress_hook=_upload_callback,
                            overwrite=True,
                        )
                    if not reported_progress and total_size == 0 and progress_hook is not None:
                        with progress_lock:
                            if not cancel_event.is_set() and not progress_hook(100.0):
                                interrupted = True
                                cancel_event.set()
                                raise InterruptedError("Upload interrupted by callback function")
                    with progress_lock:
                        transferred_bytes += file_size - file_loaded

                _DataHandler._run_with_concurrency(files, nb_threads, _upload_file, cancel_event)
        except InterruptedError as _:
            de = DetailedErrorResponse(error={"code": "UploadInterrupted",
                                              "message": "Upload was interrupted by user."})
            return Response(499, de, None)
        except Exception as e:
            if interrupted:
                de = DetailedErrorResponse(error={"code": "UploadInterrupted",
                                                  "message": "Upload was interrupted by user."})
                return Response(499, de, None)
            de = DetailedErrorResponse(error={"code": "UploadFailure",
                                              "message": f"Upload failed: {e}."})
            return Response(500, de, None)
        return Response(200, None, None)

    @staticmethod
    def list_data(container_url: str, proxies: Optional[dict] = None) -> Response[list[str]]:
        try:
            with contextlib.closing(ContainerClient.from_container_url(container_url, proxies=proxies)) as client:
                blob_names = [name for name in client.list_blob_names()]
        except Exception as e:
            de = DetailedErrorResponse(error={"code": "ListFailure",
                                              "message": f"List failed: {e}."})
            return Response(500, de, None)
        return Response(200, None, blob_names)

    @staticmethod
    def delete_data(container_url: str, files_to_delete: list[str], proxies: Optional[dict] = None) -> Response[None]:
        failed = []
        with contextlib.closing(ContainerClient.from_container_url(container_url, proxies=proxies)) as client:
            for file in files_to_delete:
                try:
                    client.delete_blob(file)
                except Exception as _:
                    failed.append(file)
        if not failed:
            return Response(204, None, None)
        detailed_error = DetailedError(code="DeletionFailed", message="Failed to delete one or multiple files",
                                       details=[Error(code="DeletionFailed", message="Failed to delete a file",
                                                      target=fail) for fail in failed])
        return Response(400, DetailedErrorResponse(error=detailed_error), None)


class RealityDataHandler:
    """
    Class for uploading to, downloading from, and listing a reality data
    """

    def __init__(self, token_factory, **kwargs) -> None:
        """
        Constructor method

        :param token_factory: An object that implements a ``get_token() -> str`` method.
        :type token_factory: Object
        :param \\**kwargs: Internal parameters used only for development purposes.
        """
        self._service = RealityCaptureService(token_factory, **kwargs)
        self._progress_hook = None

    def _get_link(self, rd_id: str, itwin_id: Optional[str], read_only: bool) -> Response[ContainerDetails]:
        if not read_only:
            return self._service.get_reality_data_write_access(rd_id, itwin_id)
        return self._service.get_reality_data_read_access(rd_id, itwin_id)

    def _set_authoring(self, rd_id: str, authoring: bool) -> Response[RealityData]:
        rdu = RealityDataUpdate(authoring=authoring)
        return self._service.update_reality_data(rdu, rd_id)

    def upload_data(self, reality_data_id: str, src: str,
                    reality_data_dst: str = "", itwin_id: Optional[str] = None) -> Response[None]:
        """
        Upload files to a reality data.

        :param reality_data_id: Id of the Reality Data.
        :param src: Source path to upload. If directory, all the files in the directory will be uploaded recursively.
        :param reality_data_dst: Destination of the data inside the Reality Data, default to root.
        :param itwin_id: Optional iTwin id for finding the reality data.
        :return: A Response[None] containing the error from the service if any.
        """

        rlink = self._get_link(reality_data_id, itwin_id, False)
        if rlink.is_error():
            return Response(rlink.status_code, rlink.error, None)
        r = self._set_authoring(reality_data_id, True)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        resp = None
        upload_exc = None
        try:
            resp = _DataHandler.upload_data(rlink.value.links.container_url.href,
                                            src, reality_data_dst, self._progress_hook, self._service._proxies)
        except BaseException as exc:
            upload_exc = exc
            raise
        finally:
            try:
                r = self._set_authoring(reality_data_id, False)
            except Exception:
                if upload_exc is None and (resp is None or not resp.is_error()):
                    raise
                r = None
        if not resp.is_error() and r is not None and r.is_error():
            return Response(r.status_code, r.error, None)
        return resp

    def download_data(self, reality_data_id: str, dst: str,
                      reality_data_src: str = "", itwin_id: Optional[str] = None) -> Response[None]:
        """
        Download files from a reality data.

        :param reality_data_id: Id of the Reality Data.
        :param dst: Destination path of the downloads.
        :param reality_data_src: Source folder to download in the Reality Data, default to root.
        :param itwin_id: Optional iTwin id for finding the reality data.
        :return: A Response[None] containing the error from the service if any.
        """
        r = self._get_link(reality_data_id, itwin_id, True)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.download_data(r.value.links.container_url.href, dst, reality_data_src, self._progress_hook,
                                          self._service._proxies)

    def list_data(self, reality_data_id, itwin_id: Optional[str] = None) -> Response[list[str]]:
        """
        List all the files inside a reality data.

        :param reality_data_id: Id of the Reality Data.
        :param itwin_id: Optional iTwin id for finding the reality data.
        :return: A Response[list[str]] containing either the files in the Reality Data or the error from the service.
        """
        r = self._get_link(reality_data_id, itwin_id, True)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.list_data(r.value.links.container_url.href, self._service._proxies)

    def delete_data(self, reality_data_id, files_to_delete: list[str],
                    itwin_id: Optional[str] = None) -> Response[None]:
        """
        Delete specified files from a reality data.

        :param reality_data_id: id of the Reality Data.
        :param files_to_delete: List of files to delete.
        :param itwin_id: iTwin id for finding the bucket.
        :return: A Response[None] containing either the files in the bucket or the error from the service.
        """
        r = self._get_link(reality_data_id, itwin_id, False)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.delete_data(r.value.links.container_url.href, files_to_delete, self._service._proxies)

    def set_progress_hook(self, hook: Optional[Callable[[float], bool]]) -> None:
        """
        Set the progress hook.

        :param hook: Function taking a float as an argument and returning a bool.
         When returning false, the ongoing action will be cancelled. Can be None if no progress hook is needed.
        """
        self._progress_hook = hook

    def set_proxy(self, proxy: str, username: Optional[str] = None, password: Optional[str] = None) -> None:
        """
        Set proxy server info, used for both service calls and data transfers.

        :param proxy: Proxy server URL or host and port
        :param username: Optional username for proxy server
        :param password: Optional password for proxy server, requires a username
        :raises ValueError: If the proxy URL is invalid or unsupported, or if a password is given without a username
        """
        self._service.set_proxy(proxy, username, password)

    def unset_proxy(self) -> None:
        """
        Remove proxy server info.
        """
        self._service.unset_proxy()


class BucketDataHandler:
    """
    Class for uploading to, downloading from, and listing a bucket
    """

    def __init__(self, token_factory, **kwargs) -> None:
        """
        Constructor method

        :param token_factory: An object that implements a ``get_token() -> str`` method.
        :type token_factory: Object
        :param \\**kwargs: Internal parameters used only for development purposes.
        """
        self._service = RealityCaptureService(token_factory, **kwargs)
        self._progress_hook = None

    def _get_bucket(self, itwin_id: str) -> Response[BucketResponse]:
        return self._service.get_bucket(itwin_id)

    def upload_data(self, itwin_id: str, src: str, bucket_dst: str = "", ) -> Response[None]:
        """
        Upload files to a bucket.

        :param itwin_id: iTwin id for finding the bucket.
        :param src: Source path to upload. If directory, all the files in the directory will be uploaded recursively.
        :param bucket_dst: Destination of the data inside the bucket, default to root.
        :return: A Response[None] containing the error from the service if any.
        """

        r = self._get_bucket(itwin_id)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.upload_data(r.value.links.container_url.href, src, bucket_dst, self._progress_hook,
                                        self._service._proxies)

    def download_data(self, itwin_id: str, dst: str,
                      bucket_src: str = "") -> Response[None]:
        """
        Download files from a bucket.

        :param itwin_id: iTwin id for finding the bucket.
        :param dst: Destination path of the downloads.
        :param bucket_src: Source folder to download in the bucket, default to root.
        :return: A Response[None] containing the error from the service if any.
        """
        r = self._get_bucket(itwin_id)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.download_data(r.value.links.container_url.href, dst, bucket_src, self._progress_hook,
                                          self._service._proxies)

    def list_data(self, itwin_id: str) -> Response[list[str]]:
        """
        List all the files inside a bucket.

        :param itwin_id: iTwin id for finding the bucket.
        :return: A Response[list[str]] containing either the files in the bucket or the error from the service.
        """
        r = self._get_bucket(itwin_id)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.list_data(r.value.links.container_url.href, self._service._proxies)

    def delete_data(self, itwin_id, files_to_delete: list[str]) -> Response[None]:
        """
        Delete specified files from a bucket.

        :param itwin_id: iTwin id for finding the bucket.
        :param files_to_delete: List of files to delete.
        :return: A Response[None] containing either the files in the bucket or the error from the service.
        """
        r = self._get_bucket(itwin_id)
        if r.is_error():
            return Response(r.status_code, r.error, None)
        return _DataHandler.delete_data(r.value.links.container_url.href, files_to_delete, self._service._proxies)

    def set_progress_hook(self, hook: Optional[Callable[[float], bool]]) -> None:
        """
        Set the progress hook.

        :param hook: Function taking a float as an argument and returning a bool.
         When returning false, the ongoing action will be cancelled. Can be None if no progress hook is needed.
        """
        self._progress_hook = hook

    def set_proxy(self, proxy: str, username: Optional[str] = None, password: Optional[str] = None) -> None:
        """
        Set proxy server info, used for both service calls and data transfers.

        :param proxy: Proxy server URL or host and port
        :param username: Optional username for proxy server
        :param password: Optional password for proxy server, requires a username
        :raises ValueError: If the proxy URL is invalid or unsupported, or if a password is given without a username
        """
        self._service.set_proxy(proxy, username, password)

    def unset_proxy(self) -> None:
        """
        Remove proxy server info.
        """
        self._service.unset_proxy()

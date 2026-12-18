============
Training S2D
============

Use ``JobType.TRAINING_S2D`` to train a photo segmentation detector for a
:doc:`segmentation2d` job. This is a Reality Analysis service job.

Provide exactly one annotated ContextScene identifier in ``inputs.segmentations2D``
and the new detector's name in ``inputs.detectorName``. The photos must have
semantic segmentation annotations, not object-detection boxes. To use a training
preset, provide its reference in ``inputs.preset``.

Request ``TrainingS2DOutputsCreate.DETECTOR`` when creating the job. The returned
specification identifies the trained detector in ``outputs.detector``. On deployments
that support metrics delivery, also request ``TrainingS2DOutputsCreate.METRICS``
to receive ``outputs.metrics``. Validation does not require metrics delivery.

Options
=======

* ``epochs`` is a positive integer; the worker defaults to 2.
* ``validationSplit`` is the fraction of source photos to reserve for validation,
  from 0 inclusive to 1 exclusive. At 0 (the default), the final training weights
  are exported. With validation enabled, the worker exports the weights with the
  highest validation mean IoU.
* ``versionNumber`` is the detector version string (default ``"1.0"``).
* RGB is the only supported image feature. Omit ``features``, pass an empty list,
  or specify ``[ImageFeature.RGB]``.

Example
=======

.. literalinclude:: examples/training_s2d.py
   :language: Python

Classes
=======

.. currentmodule:: reality_capture.specifications.training

.. autopydantic_model:: TrainingS2DSpecificationsCreate

.. autoclass:: TrainingS2DOutputsCreate
   :members:
   :undoc-members:

.. autopydantic_model:: TrainingS2DSpecifications

.. autopydantic_model:: TrainingS2DInputs
   :model-show-json: False

.. autopydantic_model:: TrainingS2DOutputs
   :model-show-json: False

.. autopydantic_model:: TrainingS2DOptions
   :model-show-json: False

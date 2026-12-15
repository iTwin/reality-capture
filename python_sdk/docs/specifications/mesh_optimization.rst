=================
Mesh optimization
=================

The mesh optimization job converts one or more mesh Reality Data inputs into
a single optimized mesh. It supports 3MX, 3SM and OBJ inputs, including meshes
referenced by a ContextScene.

Supported outputs are 3D Tiles 1.0 and 1.1. I3S 1.9 SLPK is supported for
georeferenced OBJ inputs; enabling the experimental ``reconstructFromLeaves``
option also allows 3MX and 3SM inputs, including mixed 3MX/3SM/OBJ jobs. I3S
requires a projected output CRS in meters. 3D Tiles inputs are not supported
by the leaf-reconstruction workflow.

When ``outputFormat`` is omitted or null, the intended execution default is
``3DTiles_1.1``. When ``outputCrs`` is omitted or null, georeferenced inputs
use ECEF and local inputs retain local coordinates. Mixing local and
georeferenced inputs without a known transformation is rejected.

Examples
========

.. literalinclude:: examples/mesh_optimization_specs.py
  :language: Python

Classes
========

.. currentmodule:: reality_capture.specifications.mesh_optimization

.. autopydantic_model:: MeshOptimizationSpecificationsCreate

.. autopydantic_model:: MeshOptimizationSpecifications

.. autopydantic_model:: MeshOptimizationInputs
    :model-show-json: False

.. autopydantic_model:: MeshOptimizationOptions
    :model-show-json: False

.. autoclass:: MeshOptimizationFormat
    :show-inheritance:
    :members:
    :undoc-members:

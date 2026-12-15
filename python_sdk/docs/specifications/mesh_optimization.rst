=================
Mesh optimization
=================

The mesh optimization job converts one or more mesh Reality Data inputs into
a single optimized mesh. It supports 3MX, 3SM and OBJ inputs, including meshes
referenced by a ContextScene.

Supported outputs are 3D Tiles 1.0 and 1.1, and I3S 1.9 SLPK. SLPK requires
georeferenced inputs: without leaf reconstruction, only OBJ inputs are
supported; with the experimental ``reconstructFromLeaves`` option enabled,
3MX, 3SM and OBJ inputs can be used, including mixed jobs. The I3S output CRS
must be projected and use meters. 3D Tiles inputs are not supported by the
leaf-reconstruction workflow.

When ``outputFormat`` is omitted or null, the intended execution default is
``3DTiles_1.1``. Georeferenced 3D Tiles output only accepts ``EPSG:4978``
(ECEF). If ``outputCrs`` is omitted or null, ECEF is selected with a warning;
any other output CRS is rejected. Local inputs retain local coordinates when
``outputCrs`` is omitted.
For I3S, the CRS of the first input is used; specify ``outputCrs`` if that CRS
is not projected in meters. Mixing local and georeferenced inputs without a
known transformation is rejected.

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

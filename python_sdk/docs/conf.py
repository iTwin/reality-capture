# Configuration file for the Sphinx documentation builder.
#
# For the full list of built-in configuration values, see the documentation:
# https://www.sphinx-doc.org/en/master/usage/configuration.html

# -- Project information -----------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#project-information

import reality_capture
import datetime

project = 'Reality Capture'
copyright = f'{datetime.datetime.now().year}, Bentley Systems'
author = 'Bentley Systems'
release = reality_capture.__version__

# -- General configuration ---------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#general-configuration

extensions = ['myst_parser', 'sphinx.ext.autodoc', 'sphinxcontrib.autodoc_pydantic']

templates_path = ['_templates']
exclude_patterns = ['_build', 'Thumbs.db', '.DS_Store', 'specifications/point_cloud_conversion.rst']

# -- Options for HTML output -------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#options-for-html-output

html_theme = 'sphinx_rtd_theme'

# Pydantic
autodoc_pydantic_settings_show_json = True
autodoc_pydantic_field_show_alias = False
autodoc_pydantic_model_show_field_summary = False
autodoc_pydantic_model_summary_list_order = 'bysource'

# Autodoc
autodoc_class_signature = 'separated'
autodoc_member_order = 'bysource'

# ReadTheDocsLink
html_context = {
    "display_github": True,  # Integrate GitHub
    "github_user": "iTwin",  # Username
    "github_repo": "reality-capture",  # Repo name
    "github_version": "main",  # Version
    "conf_py_path": "/python_sdk/docs/",  # Path in the checkout to the docs root
    "current_version": release,
    "versions": ["latest", "2.11.0", "2.10.0", "2.9.1", "2.9.0", "2.8.0", "2.7.0"],
}

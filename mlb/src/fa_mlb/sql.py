"""Literals for the DuckDB statements built as text (file paths and lists of them cannot always be bound as
parameters, e.g. a COPY target): one place that quotes them, so a path with an apostrophe stays one literal."""

from __future__ import annotations

from pathlib import Path
from typing import Iterable


def lit(value: str | Path) -> str:
    """A SQL string literal: single quotes, with any single quote inside doubled."""
    s = value.as_posix() if isinstance(value, Path) else str(value)
    return "'" + s.replace("'", "''") + "'"


def lit_list(values: Iterable[str | Path]) -> str:
    """A DuckDB list of string literals, for read_parquet([...])."""
    return "[" + ", ".join(lit(v) for v in values) + "]"


def lit_in(values: Iterable[str | Path]) -> str:
    """The inside of an IN (...) list of string literals."""
    return ", ".join(lit(v) for v in values)

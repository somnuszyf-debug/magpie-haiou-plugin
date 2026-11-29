from __future__ import annotations

import json
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator


def new_trace_id() -> str:
    return uuid.uuid4().hex


@dataclass(slots=True)
class TraceEvent:
    trace_id: str
    span_id: str
    name: str
    timestamp: float
    attributes: dict[str, Any] = field(default_factory=dict)
    parent_span_id: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "trace_id": self.trace_id,
            "span_id": self.span_id,
            "parent_span_id": self.parent_span_id,
            "name": self.name,
            "timestamp": self.timestamp,
            "attributes": self.attributes,
        }


class JsonlSink:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def write(self, event: TraceEvent) -> None:
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(event.to_dict(), ensure_ascii=False) + "\n")


class NullSink:
    def write(self, event: TraceEvent) -> None:
        return None


class Tracer:
    def __init__(self, sinks: list[Any] | None = None, trace_id: str | None = None) -> None:
        self.sinks = sinks or [NullSink()]
        self.trace_id = trace_id or new_trace_id()

    def emit(self, name: str, **attributes: Any) -> TraceEvent:
        event = TraceEvent(
            trace_id=self.trace_id,
            span_id=uuid.uuid4().hex[:16],
            name=name,
            timestamp=time.time(),
            attributes=attributes,
        )
        for sink in self.sinks:
            sink.write(event)
        return event

    @contextmanager
    def span(self, name: str, **attributes: Any) -> Iterator[TraceEvent]:
        event = self.emit(name, **attributes)
        try:
            yield event
        except Exception as exc:
            self.emit(f"{name}.error", error=repr(exc))
            raise

    def emit_dict(self, name: str, data: dict[str, Any]) -> TraceEvent:
        return self.emit(name, **data)

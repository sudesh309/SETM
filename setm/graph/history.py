"""Undo and redo for graph writes.

Every write to the store is one *change*: copies of the elements, relations and
project details it touched, as they were before and as they were after. Undoing
puts the "before" copies back, redoing puts the "after" copies back; the store
does the putting back, this module only keeps the two stacks.

The history lives in memory with the store. A new store -- another project, a
reload, an import, a changed ontology -- starts with an empty one, because the
old copies may no longer fit what is loaded.
"""

from __future__ import annotations

import itertools
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any

from ..errors import ConflictError
from ..model import Edge, Node, Provenance

#: How many changes can be undone. Copies are small, so this bounds memory
#: during a bulk import rather than what a person would ever step back through.
HISTORY_LIMIT = 100

#: Numbers changes across every store in this process, so the number of a change
#: in one project can never name a different change in the next one opened.
_change_ids = itertools.count(1)

#: What a change touched: ("node", id), ("edge", id) or ("project", "").
Key = tuple[str, str]


def copy_node(node: Node) -> Node:
    return replace(node, properties=dict(node.properties), provenance=replace(node.provenance))


def copy_edge(edge: Edge) -> Edge:
    return replace(edge, properties=dict(edge.properties), provenance=replace(edge.provenance))


def carry_on(state: Provenance, current: Provenance | None, actor: str) -> Provenance:
    """Provenance for an element being put back.

    The revision moves forward, never back: a page that still holds the undone
    version must be told it is out of date, not have its write accepted.
    """
    restored = replace(state, revision=max(state.revision, current.revision if current else 0))
    restored.touch(actor)
    return restored


@dataclass
class Change:
    """One undoable step, possibly made of several writes."""

    label: str = ""
    actor: str = ""
    #: Set when the change is recorded; None while it is being made, and for a
    #: write that turned out to alter nothing.
    id: int | None = None
    before: dict[Key, Any] = field(default_factory=dict)
    after: dict[Key, Any] = field(default_factory=dict)
    #: Any write happened, even one that altered nothing.
    wrote: bool = False

    def describe(self) -> dict[str, Any]:
        return {"id": self.id, "label": self.label, "actor": self.actor}

    def altered(self) -> bool:
        return any(_content(self.before[key]) != _content(self.after[key]) for key in self.before)


def _content(state: Any) -> Any:
    """What a person would call a difference: everything except provenance."""
    if isinstance(state, Node):
        return (state.type, state.properties)
    if isinstance(state, Edge):
        return (state.type, state.source, state.target, state.properties)
    return state


class History:
    """The undo and redo stacks. The store's lock guards every call."""

    def __init__(self, limit: int = HISTORY_LIMIT) -> None:
        self.limit = limit
        self._undo: list[Change] = []
        self._redo: list[Change] = []

    def record(self, change: Change) -> None:
        change.id = next(_change_ids)
        self._undo.append(change)
        del self._undo[: -self.limit]
        self._redo.clear()

    def step(self, direction: str, change_id: int | None, put_back: Callable[[Change], None]) -> Change:
        """Undo or redo the newest change, moving it to the other stack."""
        source, destination = (self._undo, self._redo) if direction == "undo" else (self._redo, self._undo)
        if not source:
            raise ConflictError(f"There is nothing to {direction}")
        change = source[-1]
        if change_id is not None and change.id != change_id:
            raise ConflictError(
                f"Something else has changed since, so this can no longer be {'undone' if direction == 'undo' else 'redone'} "
                f"on its own. The latest change is: {change.label}",
                latest=change.describe(),
            )
        put_back(change)
        destination.append(source.pop())
        return change

    def describe(self) -> dict[str, Any]:
        return {
            "undo": self._undo[-1].describe() if self._undo else None,
            "redo": self._redo[-1].describe() if self._redo else None,
        }

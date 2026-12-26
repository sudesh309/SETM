"""In-memory indexed graph with ontology-checked writes.

The store owns the authoritative copy of the project graph while the process is
running. Every mutation validates against the ontology, bumps provenance, and
marks the store dirty so the persistence layer knows to flush.

Indices are plain dicts of sets: for the graph sizes this tool targets (tens of
thousands of elements) that is comfortably fast, and it keeps the code readable.
See ``setm/graph/_fastpath.py`` for the optional Rust acceleration hook.

Concurrency: the HTTP server answers each request on its own thread, so reads
and writes can overlap. Every method takes the store's re-entrant lock, which
makes each call safe on its own (iterating an index while another thread adds
to it would otherwise raise "changed size during iteration"). A caller that
needs several reads to agree with each other -- a KPI report, a graph payload --
wraps them in ``with store.reading():``.

Undo: every write is recorded as a change (see ``setm/graph/history.py``). A
caller that makes several writes as one step wraps them in
``with store.change():``; if one of them fails, none of them happened.
"""

from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import Any, Callable, Iterable, Iterator

from ..errors import ConflictError, NotFoundError, ValidationError
from ..model import Edge, GraphDocument, Node, new_id, utc_now
from ..ontology.schema import Ontology
from ..ontology.validate import (
    cardinality_conflict,
    cardinality_error,
    cardinality_limits,
    validate_edge,
    validate_node,
)
from .history import Change, History, Key, carry_on, copy_edge, copy_node

#: The parts of the project header a person can edit.
PROJECT_FIELDS = ("name", "programme", "phase", "description", "chief_engineer")


class GraphStore:
    """Thread-safe, ontology-aware graph container."""

    def __init__(self, document: GraphDocument, ontology: Ontology, *, strict: bool = False) -> None:
        self.ontology = ontology
        self.strict = strict
        self._lock = threading.RLock()
        self._nodes: dict[str, Node] = {}
        self._edges: dict[str, Edge] = {}
        self._out: dict[str, set[str]] = {}
        self._in: dict[str, set[str]] = {}
        self._nodes_by_type: dict[str, set[str]] = {}
        self._edges_by_type: dict[str, set[str]] = {}
        #: Lower-cased free-text haystack per node, built on first search and
        #: dropped whenever the node changes.
        self._search_text: dict[str, str] = {}
        self.project = document.project
        self.revision = document.revision
        self.ontology_id = document.ontology_id or ontology.id
        self.ontology_version = document.ontology_version or ontology.version
        self.dirty = False
        #: The project ontology in authoring form, carried so a save writes it
        #: back with the graph (see GraphDocument.ontology).
        self.ontology_source: dict[str, Any] = document.ontology
        self._history = History()
        self._change: Change | None = None
        self._load(document)

    # -- loading ------------------------------------------------------------
    def _load(self, document: GraphDocument) -> None:
        for node in document.nodes:
            self._nodes[node.id] = node
            self._nodes_by_type.setdefault(node.type, set()).add(node.id)
            self._out.setdefault(node.id, set())
            self._in.setdefault(node.id, set())
        for edge in document.edges:
            if edge.source not in self._nodes or edge.target not in self._nodes:
                continue  # dangling edges are reported by `validate`, not loaded
            self._edges[edge.id] = edge
            self._edges_by_type.setdefault(edge.type, set()).add(edge.id)
            self._out[edge.source].add(edge.id)
            self._in[edge.target].add(edge.id)

    # -- reads --------------------------------------------------------------
    @contextmanager
    def reading(self) -> Iterator["GraphStore"]:
        """Hold the store still across several reads, so they see one revision."""
        with self._lock:
            yield self

    @property
    def node_count(self) -> int:
        return len(self._nodes)

    @property
    def edge_count(self) -> int:
        return len(self._edges)

    def has_node(self, node_id: str) -> bool:
        return node_id in self._nodes

    def node(self, node_id: str) -> Node:
        try:
            return self._nodes[node_id]
        except KeyError:
            raise NotFoundError(f"No node with id '{node_id}'", node_id=node_id) from None

    def edge(self, edge_id: str) -> Edge:
        try:
            return self._edges[edge_id]
        except KeyError:
            raise NotFoundError(f"No edge with id '{edge_id}'", edge_id=edge_id) from None

    def nodes(self) -> list[Node]:
        with self._lock:
            return list(self._nodes.values())

    def edges(self) -> list[Edge]:
        with self._lock:
            return list(self._edges.values())

    def nodes_of_type(self, type_name: str, *, include_subtypes: bool = True) -> list[Node]:
        with self._lock:
            if not include_subtypes:
                return [self._nodes[i] for i in self._nodes_by_type.get(type_name, ())]
            # is_a is memoised by the ontology, so this is a dict lookup per stored type.
            matching = [t for t in self._nodes_by_type if self.ontology.is_a(t, type_name)]
            return [self._nodes[i] for t in matching for i in self._nodes_by_type[t]]

    def edges_of_type(self, type_name: str) -> list[Edge]:
        with self._lock:
            return [self._edges[i] for i in self._edges_by_type.get(type_name, ())]

    def out_edges(self, node_id: str, types: Iterable[str] | None = None) -> list[Edge]:
        allowed = set(types) if types else None
        with self._lock:
            return [
                self._edges[i]
                for i in self._out.get(node_id, ())
                if allowed is None or self._edges[i].type in allowed
            ]

    def in_edges(self, node_id: str, types: Iterable[str] | None = None) -> list[Edge]:
        allowed = set(types) if types else None
        with self._lock:
            return [
                self._edges[i]
                for i in self._in.get(node_id, ())
                if allowed is None or self._edges[i].type in allowed
            ]

    def has_edge(self, node_id: str, type_name: str, *, direction: str = "out") -> bool:
        """Does the node have at least one ``type_name`` relation in that direction?

        The KPI engine asks this of every activity for several relation types;
        answering it without building a list is most of what makes the report fast.
        """
        index = self._out if direction == "out" else self._in
        with self._lock:
            edges = self._edges
            return any(edges[i].type == type_name for i in index.get(node_id, ()))

    def edge_types_at(self, node_id: str, *, direction: str = "out") -> set[str]:
        """The distinct relation types on one side of a node."""
        index = self._out if direction == "out" else self._in
        with self._lock:
            edges = self._edges
            return {edges[i].type for i in index.get(node_id, ())}

    def adjacency(self, types: Iterable[str] | None = None) -> dict[str, list[Edge]]:
        """Outgoing edges for every node, built under one lock.

        For whole-graph walks (cycle detection) that would otherwise call
        out_edges once per node. Per-node order matches out_edges exactly, so a
        walk visits neighbours in the same order either way.
        """
        allowed = set(types) if types else None
        with self._lock:
            edges = self._edges
            return {
                node_id: [edges[i] for i in ids if allowed is None or edges[i].type in allowed]
                for node_id, ids in self._out.items()
            }

    def incident_edges(self, node_id: str) -> list[Edge]:
        with self._lock:
            ids = self._out.get(node_id, set()) | self._in.get(node_id, set())
            return [self._edges[i] for i in ids]

    def neighbours(self, node_id: str, *, direction: str = "both", types: Iterable[str] | None = None) -> list[Node]:
        found: list[Node] = []
        if direction in ("out", "both"):
            found += [self._nodes[e.target] for e in self.out_edges(node_id, types)]
        if direction in ("in", "both"):
            found += [self._nodes[e.source] for e in self.in_edges(node_id, types)]
        seen: set[str] = set()
        unique = []
        for node in found:
            if node.id not in seen:
                seen.add(node.id)
                unique.append(node)
        return unique

    def degree(self, node_id: str) -> int:
        return len(self._out.get(node_id, ())) + len(self._in.get(node_id, ()))

    def edges_among(self, node_ids: Iterable[str], types: Iterable[str] | None = None) -> list[Edge]:
        """Every edge whose two ends are both in ``node_ids`` (the induced edge set).

        Picks the cheaper route: for a small selection, walk each node's outgoing
        index; for most of the graph, one pass over all edges beats thousands of
        per-node lookups.
        """
        allowed = set(types) if types else None
        ids = node_ids if isinstance(node_ids, (set, frozenset, dict)) else set(node_ids)
        with self._lock:
            if len(ids) * 4 < len(self._nodes):
                candidates = (self._edges[e] for i in ids for e in self._out.get(i, ()))
            else:
                candidates = iter(self._edges.values())
            return [
                e
                for e in candidates
                if e.source in ids and e.target in ids and (allowed is None or e.type in allowed)
            ]

    def iter_nodes(self) -> Iterator[Node]:
        return iter(self.nodes())

    def _haystack(self, node: Node) -> str:
        text = self._search_text.get(node.id)
        if text is None:
            text = self._search_text[node.id] = " ".join(
                [node.id, node.type] + [str(v) for v in node.properties.values() if v is not None]
            ).lower()
        return text

    def find_nodes(
        self,
        *,
        types: Iterable[str] | None = None,
        text: str = "",
        properties: dict[str, Any] | None = None,
        predicate: Callable[[Node], bool] | None = None,
    ) -> list[Node]:
        """Filter nodes by type, free-text, exact property match and/or a callable."""
        type_set = set(types) if types else None
        needle = text.strip().lower()
        with self._lock:
            results = []
            for node in self._nodes.values():  # insertion order keeps results stable
                if type_set and node.type not in type_set:
                    continue
                if properties and any(str(node.properties.get(k, "")) != str(v) for k, v in properties.items()):
                    continue
                if needle and needle not in self._haystack(node):
                    continue
                if predicate and not predicate(node):
                    continue
                results.append(node)
            return results

    # -- undoable changes ---------------------------------------------------
    @contextmanager
    def change(self, label: str = "", *, actor: str = "") -> Iterator[Change]:
        """Make the writes inside one undoable step, all or nothing.

        Nested uses join the outermost one, so each write method can open its
        own and a caller can still group several. The label shown for the step
        is the outermost one given, else that of the first write.
        """
        with self._lock:
            if self._change is not None:
                self._change.label = self._change.label or label
                self._change.actor = self._change.actor or actor
                yield self._change
                return
            change = self._change = Change(label=label, actor=actor)
            try:
                yield change
            except BaseException:
                self._put_back(change.before)
                raise
            finally:
                self._change = None
            if not change.wrote:
                return
            change.after = {key: self._copy_of(key) for key in change.before}
            if change.altered():
                self._history.record(change)
            self._bump()

    def _touch(self, kind: str, element_id: str = "") -> None:
        """Note an element's state just before the first write to it."""
        assert self._change is not None, "writes happen inside change()"
        self._change.wrote = True
        key = (kind, element_id)
        if key not in self._change.before:
            self._change.before[key] = self._copy_of(key)

    def _copy_of(self, key: Key) -> Any:
        kind, element_id = key
        if kind == "node":
            node = self._nodes.get(element_id)
            return copy_node(node) if node else None
        if kind == "edge":
            edge = self._edges.get(element_id)
            return copy_edge(edge) if edge else None
        return {name: getattr(self.project, name) for name in PROJECT_FIELDS}

    def _reverse(self, states: dict[Key, Any], opposite: dict[Key, Any], actor: str) -> None:
        """Put ``states`` back, readying ``opposite`` for the way back again."""
        for (kind, element_id), state in opposite.items():
            current = {"node": self._nodes, "edge": self._edges}.get(kind, {}).get(element_id)
            if state is not None and current is not None:
                # An element removed here and later restored must not come back
                # under a revision number that has already been used.
                state.provenance.revision = max(state.provenance.revision, current.provenance.revision)
        self._put_back(states, actor=actor)

    def _put_back(self, states: dict[Key, Any], *, actor: str | None = None) -> None:
        """Restore recorded states. With an ``actor`` it counts as an edit by them.

        Relations go first and come back last, so an index never points at an
        element that is not there.
        """
        nodes = {i: state for (kind, i), state in states.items() if kind == "node"}
        edges = {i: state for (kind, i), state in states.items() if kind == "edge"}
        previous = {i: self._edges.get(i) for i in edges}
        for edge_id in edges:
            self._remove_edge(edge_id)
        for node_id, state in nodes.items():
            if state is None:
                self._remove_node(node_id)
                continue
            current = self._nodes.get(node_id)
            node = current or copy_node(state)
            if current:
                self._nodes_by_type.get(current.type, set()).discard(node_id)
            node.type, node.properties = state.type, dict(state.properties)
            node.provenance = (
                carry_on(state.provenance, current.provenance if current else None, actor)
                if actor is not None else state.provenance
            )
            self._insert_node(node)
        for edge_id, state in edges.items():
            if state is None:
                continue
            current = previous[edge_id]
            edge = current or copy_edge(state)
            edge.type, edge.source, edge.target = state.type, state.source, state.target
            edge.properties = dict(state.properties)
            edge.provenance = (
                carry_on(state.provenance, current.provenance if current else None, actor)
                if actor is not None else state.provenance
            )
            self._insert_edge(edge)
        for name, value in (states.get(("project", "")) or {}).items():
            setattr(self.project, name, value)

    def undo(self, change_id: int | None = None, *, actor: str = "unknown") -> Change:
        """Take back the latest change, or refuse if ``change_id`` is not it."""
        with self._lock:
            change = self._history.step("undo", change_id, lambda c: self._reverse(c.before, c.after, actor))
            self._bump()
            return change

    def redo(self, change_id: int | None = None, *, actor: str = "unknown") -> Change:
        with self._lock:
            change = self._history.step("redo", change_id, lambda c: self._reverse(c.after, c.before, actor))
            self._bump()
            return change

    def history(self) -> dict[str, Any]:
        """What undo and redo would act on next."""
        with self._lock:
            return self._history.describe()

    def _type_word(self, node: Node) -> str:
        spec = self.ontology.node_types.get(node.type)
        return spec.label if spec else node.type

    def _name_of(self, node_id: str) -> str:
        node = self._nodes.get(node_id)
        return node.label if node else node_id

    # -- writes -------------------------------------------------------------
    def add_node(
        self,
        type_name: str,
        properties: dict[str, Any] | None = None,
        *,
        node_id: str | None = None,
        actor: str = "unknown",
        source: str = "manual",
    ) -> Node:
        with self._lock:
            node = Node(
                id=node_id or new_id(type_name.lower()[:12]),
                type=type_name,
                properties=dict(properties or {}),
            )
            if node.id in self._nodes:
                raise ConflictError(f"A node with id '{node.id}' already exists", node_id=node.id)
            node.provenance.created_by = node.provenance.updated_by = actor
            node.provenance.source = source
            validate_node(self.ontology, node, strict=self.strict)
            with self.change(f"Add {self._type_word(node)} \"{node.label}\"", actor=actor):
                self._touch("node", node.id)
                self._insert_node(node)
            return node

    def _insert_node(self, node: Node) -> None:
        self._nodes[node.id] = node
        self._nodes_by_type.setdefault(node.type, set()).add(node.id)
        self._out.setdefault(node.id, set())
        self._in.setdefault(node.id, set())
        self._search_text.pop(node.id, None)

    def _remove_node(self, node_id: str) -> None:
        node = self._nodes.pop(node_id, None)
        if node is None:
            return
        self._nodes_by_type.get(node.type, set()).discard(node_id)
        self._out.pop(node_id, None)
        self._in.pop(node_id, None)
        self._search_text.pop(node_id, None)

    def update_node(
        self,
        node_id: str,
        properties: dict[str, Any],
        *,
        actor: str = "unknown",
        expected_revision: int | None = None,
        replace: bool = False,
    ) -> Node:
        with self._lock:
            node = self.node(node_id)
            if expected_revision is not None and node.provenance.revision != expected_revision:
                raise ConflictError(
                    f"Node '{node_id}' changed since you loaded it "
                    f"(stored revision {node.provenance.revision}, you sent {expected_revision})",
                    stored_revision=node.provenance.revision,
                )
            candidate = Node(
                id=node.id,
                type=node.type,
                properties=dict(properties) if replace else {**node.properties, **properties},
            )
            # An explicit null clears a property.
            candidate.properties = {k: v for k, v in candidate.properties.items() if v is not None}
            validate_node(self.ontology, candidate, strict=self.strict)
            with self.change(f"Edit {self._type_word(node)} \"{node.label}\"", actor=actor):
                self._touch("node", node_id)
                node.properties = candidate.properties
                node.provenance.touch(actor)
                self._search_text.pop(node_id, None)
            return node

    def retype_node(self, node_id: str, new_type: str, *, actor: str = "unknown") -> Node:
        """Change a node's type, re-checking every incident edge against the ontology."""
        with self._lock:
            node = self.node(node_id)
            if new_type == node.type:
                return node
            self.ontology.node_type(new_type)
            for edge in self.incident_edges(node_id):
                spec = self.ontology.edge_type(edge.type)
                source_type = new_type if edge.source == node_id else self._nodes[edge.source].type
                target_type = new_type if edge.target == node_id else self._nodes[edge.target].type
                if not self.ontology._type_matches(source_type, spec.domain) or not self.ontology._type_matches(
                    target_type, spec.range
                ):
                    raise ValidationError(
                        f"Cannot retype '{node_id}' to {new_type}: edge {edge.id} ({edge.type}) "
                        "would become invalid"
                    )
            old_type = node.type
            candidate = Node(id=node.id, type=new_type, properties=dict(node.properties))
            validate_node(self.ontology, candidate, strict=False)
            with self.change(f"Change the type of \"{node.label}\"", actor=actor):
                self._touch("node", node_id)
                self._nodes_by_type[old_type].discard(node_id)
                node.type = new_type
                node.properties = candidate.properties
                self._nodes_by_type.setdefault(new_type, set()).add(node_id)
                self._search_text.pop(node_id, None)
                node.provenance.touch(actor)
            return node

    def delete_node(self, node_id: str, *, cascade: bool = True, actor: str = "unknown") -> dict[str, Any]:
        with self._lock:
            node = self.node(node_id)
            incident = self.incident_edges(node_id)
            if incident and not cascade:
                raise ConflictError(
                    f"Node '{node_id}' still has {len(incident)} relation(s); "
                    "delete them first or use cascade",
                    edge_count=len(incident),
                )
            with self.change(f"Delete {self._type_word(node)} \"{node.label}\"", actor=actor):
                for edge in incident:
                    self._touch("edge", edge.id)
                    self._remove_edge(edge.id)
                self._touch("node", node_id)
                self._remove_node(node_id)
            return {"deleted_node": node_id, "deleted_edges": [e.id for e in incident]}

    def add_edge(
        self,
        type_name: str,
        source: str,
        target: str,
        properties: dict[str, Any] | None = None,
        *,
        edge_id: str | None = None,
        actor: str = "unknown",
        source_system: str = "manual",
    ) -> Edge:
        with self._lock:
            self.node(source)
            self.node(target)
            edge = Edge(
                id=edge_id or new_id("rel"),
                type=type_name,
                source=source,
                target=target,
                properties=dict(properties or {}),
            )
            if edge.id in self._edges:
                raise ConflictError(f"An edge with id '{edge.id}' already exists", edge_id=edge.id)
            edge.provenance.created_by = edge.provenance.updated_by = actor
            edge.provenance.source = source_system
            self._check_edge(edge)
            with self.change(f"Link \"{self._name_of(source)}\" to \"{self._name_of(target)}\"", actor=actor):
                self._touch("edge", edge.id)
                self._insert_edge(edge)
            return edge

    def _check_edge(self, edge: Edge) -> None:
        """Refuse a relation the ontology does not allow where it is (or would be)."""
        if edge.source == edge.target:
            raise ValidationError("An element cannot be related to itself")
        duplicate = next(
            (e for e in self.out_edges(edge.source, [edge.type]) if e.target == edge.target and e.id != edge.id),
            None,
        )
        if duplicate is not None:
            raise ConflictError(
                f"'{edge.type}' already links {edge.source} to {edge.target} (edge {duplicate.id})",
                edge_id=duplicate.id,
            )
        validate_edge(self.ontology, edge, self.node(edge.source), self.node(edge.target), strict=self.strict)
        # Only the edges already on this edge's two endpoints can breach its
        # cardinality, and the indices give those directly. Scanning every
        # edge of the type instead would make a bulk import quadratic.
        source_unique, target_unique = cardinality_limits(self.ontology, edge.type)
        candidates: list[Edge] = []
        if source_unique:
            candidates += self.out_edges(edge.source, [edge.type])
        if target_unique:
            candidates += self.in_edges(edge.target, [edge.type])
        conflict = cardinality_conflict(self.ontology, edge, candidates)
        if conflict is not None:
            raise cardinality_error(self.ontology, edge, conflict)

    def _insert_edge(self, edge: Edge) -> None:
        self._edges[edge.id] = edge
        self._edges_by_type.setdefault(edge.type, set()).add(edge.id)
        self._out[edge.source].add(edge.id)
        self._in[edge.target].add(edge.id)

    def update_edge(
        self,
        edge_id: str,
        properties: dict[str, Any],
        *,
        type_name: str | None = None,
        source: str | None = None,
        target: str | None = None,
        actor: str = "unknown",
        expected_revision: int | None = None,
    ) -> Edge:
        """Edit a relation: its properties, its type, or what it connects.

        It stays the same relation (same id), so changing who owns an activity
        is one edit rather than a delete and an add.
        """
        with self._lock:
            edge = self.edge(edge_id)
            if expected_revision is not None and edge.provenance.revision != expected_revision:
                raise ConflictError(
                    f"Edge '{edge_id}' changed since you loaded it",
                    stored_revision=edge.provenance.revision,
                )
            new_type = type_name or edge.type
            kept = edge.properties
            if new_type != edge.type:
                # The old type's own properties mean nothing on the new one.
                declared = self.ontology.edge_type(new_type).properties
                kept = {k: v for k, v in kept.items() if k in declared}
            candidate = Edge(
                id=edge.id,
                type=new_type,
                source=source or edge.source,
                target=target or edge.target,
                properties={k: v for k, v in {**kept, **properties}.items() if v is not None},
            )
            self._check_edge(candidate)
            label = f"Edit the link \"{self._name_of(edge.source)}\" to \"{self._name_of(edge.target)}\""
            with self.change(label, actor=actor):
                self._touch("edge", edge_id)
                self._remove_edge(edge_id)
                edge.type, edge.source, edge.target = candidate.type, candidate.source, candidate.target
                edge.properties = candidate.properties
                edge.provenance.touch(actor)
                self._insert_edge(edge)
            return edge

    def delete_edge(self, edge_id: str, *, actor: str = "unknown") -> dict[str, Any]:
        with self._lock:
            edge = self.edge(edge_id)
            label = f"Remove the link \"{self._name_of(edge.source)}\" to \"{self._name_of(edge.target)}\""
            with self.change(label, actor=actor):
                self._touch("edge", edge_id)
                self._remove_edge(edge_id)
            return {"deleted_edge": edge_id}

    def _remove_edge(self, edge_id: str) -> None:
        edge = self._edges.pop(edge_id, None)
        if edge is None:
            return
        self._edges_by_type.get(edge.type, set()).discard(edge_id)
        self._out.get(edge.source, set()).discard(edge_id)
        self._in.get(edge.target, set()).discard(edge_id)

    def update_project(self, values: dict[str, Any], *, actor: str = "unknown") -> Any:
        changes = {k: str(values[k]).strip() for k in PROJECT_FIELDS if values.get(k) is not None}
        if changes.get("name") == "":
            raise ValidationError("The project needs a name")
        with self._lock, self.change("Edit the project details", actor=actor):
            self._touch("project")
            for key, value in changes.items():
                setattr(self.project, key, value)
            return self.project

    def _bump(self) -> None:
        self.revision += 1
        self.dirty = True

    # -- snapshots ----------------------------------------------------------
    def snapshot(self) -> GraphDocument:
        with self._lock:
            return GraphDocument(
                project=self.project,
                ontology_id=self.ontology_id,
                ontology_version=self.ontology_version,
                nodes=list(self._nodes.values()),
                edges=list(self._edges.values()),
                revision=self.revision,
                updated_at=utc_now(),
                ontology=self.ontology_source,
            )

    def stats(self) -> dict[str, Any]:
        with self._lock:
            return {
                "nodes": len(self._nodes),
                "edges": len(self._edges),
                "revision": self.revision,
                "nodes_by_type": {t: len(ids) for t, ids in sorted(self._nodes_by_type.items()) if ids},
                "edges_by_type": {t: len(ids) for t, ids in sorted(self._edges_by_type.items()) if ids},
                "ontology": {"id": self.ontology.id, "version": self.ontology.version},
            }

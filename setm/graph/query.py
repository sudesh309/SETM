"""Traversal and traceability queries.

Nothing here hardcodes aerospace vocabulary. The "who / when / why / how / what"
grouping that the UI shows is driven by the ``question`` attribute each edge type
declares in the ontology, so a project that renames its relations still gets a
correct traceability panel.
"""

from __future__ import annotations

from collections import deque
from typing import Any, Iterable

from ..errors import ValidationError
from ..model import Edge, Node
from ._fastpath import reachable_set
from .store import GraphStore

QUESTION_ORDER = ["who", "when", "why", "how", "what", "where", "other"]


def _node_brief(store: GraphStore, node: Node) -> dict[str, Any]:
    spec = store.ontology.node_types.get(node.type)
    return {
        "id": node.id,
        "type": node.type,
        "type_label": spec.label if spec else node.type,
        "label": node.label,
        "color": spec.color if spec else "#6b7fd7",
        "properties": node.properties,
    }


def relation_wording(store: GraphStore, edge: Edge, *, forward: bool) -> str:
    """How a relation reads from its source (forward) or from its target."""
    spec = store.ontology.edge_types.get(edge.type)
    if spec is None:
        return edge.type
    # Without a reverse wording, say the forward one pointing back here.
    return spec.label if forward else (spec.inverse_label or f"← {spec.label}")


def _edge_brief(store: GraphStore, edge: Edge) -> dict[str, Any]:
    spec = store.ontology.edge_types.get(edge.type)
    return {
        "id": edge.id,
        "type": edge.type,
        "label": spec.label if spec else edge.type,
        "question": spec.question if spec else "",
        "source": edge.source,
        "target": edge.target,
        "properties": edge.properties,
    }


def subgraph(
    store: GraphStore, node_ids: Iterable[str], *, edge_types: Iterable[str] | None = None
) -> dict[str, Any]:
    """Induced subgraph: the named nodes plus every edge between them.

    The cost follows the size of the subgraph (see ``GraphStore.edges_among``),
    so a 30-node neighbourhood no longer scans every edge of a 26,000-edge
    project. Nodes keep the order they were given in.
    """
    with store.reading():
        ids = dict.fromkeys(i for i in node_ids if store.has_node(i))
        nodes = [store.node(i) for i in ids]
        edges = store.edges_among(ids, edge_types)
        return {
            "nodes": [_node_brief(store, n) for n in nodes],
            "edges": [_edge_brief(store, e) for e in edges],
        }


def neighbourhood(
    store: GraphStore,
    node_id: str,
    *,
    depth: int = 1,
    direction: str = "both",
    edge_types: Iterable[str] | None = None,
    node_types: Iterable[str] | None = None,
    limit: int = 2000,
) -> dict[str, Any]:
    """Breadth-first context around a node, capped at ``limit`` nodes."""
    store.node(node_id)  # existence check
    allowed_edges = set(edge_types) if edge_types else None
    allowed_nodes = set(node_types) if node_types else None

    distances: dict[str, int] = {node_id: 0}
    queue: deque[str] = deque([node_id])
    truncated = False
    while queue:
        current = queue.popleft()
        current_depth = distances[current]
        if current_depth >= depth:
            continue
        step: list[Edge] = []
        if direction in ("out", "both"):
            step += store.out_edges(current, allowed_edges)
        if direction in ("in", "both"):
            step += store.in_edges(current, allowed_edges)
        for edge in step:
            other = edge.target if edge.source == current else edge.source
            if other in distances:
                continue
            if allowed_nodes and store.node(other).type not in allowed_nodes:
                continue
            if len(distances) >= limit:
                truncated = True
                queue.clear()
                break
            distances[other] = current_depth + 1
            queue.append(other)

    result = subgraph(store, distances)
    for node in result["nodes"]:
        node["distance"] = distances.get(node["id"], 0)
    result["root"] = node_id
    result["truncated"] = truncated
    return result


def trace(store: GraphStore, node_id: str, *, depth: int = 2) -> dict[str, Any]:
    """Full traceability record for one element.

    Groups direct relations by the management question the ontology says each
    edge answers, then reports the upstream and downstream closure so a chief
    engineer can see both rationale and consequence.
    """
    node = store.node(node_id)
    groups: dict[str, list[dict[str, Any]]] = {q: [] for q in QUESTION_ORDER}

    for edge in store.out_edges(node_id):
        spec = store.ontology.edge_types.get(edge.type)
        question = (spec.question if spec else "") or "other"
        groups.setdefault(question, []).append(
            {
                "direction": "outgoing",
                "relation": edge.type,
                "relation_label": relation_wording(store, edge, forward=True),
                "edge_id": edge.id,
                "edge_properties": edge.properties,
                "node": _node_brief(store, store.node(edge.target)),
            }
        )
    for edge in store.in_edges(node_id):
        spec = store.ontology.edge_types.get(edge.type)
        question = (spec.question if spec else "") or "other"
        groups.setdefault(question, []).append(
            {
                "direction": "incoming",
                "relation": edge.type,
                "relation_label": relation_wording(store, edge, forward=False),
                "edge_id": edge.id,
                "edge_properties": edge.properties,
                "node": _node_brief(store, store.node(edge.source)),
            }
        )

    upstream = reachable_set(store, node_id, direction="in", max_depth=depth)
    downstream = reachable_set(store, node_id, direction="out", max_depth=depth)
    upstream.discard(node_id)
    downstream.discard(node_id)

    return {
        "node": _node_brief(store, node),
        "provenance": node.provenance.to_dict(),
        "questions": {q: items for q, items in groups.items() if items},
        "upstream": [_node_brief(store, store.node(i)) for i in sorted(upstream)],
        "downstream": [_node_brief(store, store.node(i)) for i in sorted(downstream)],
        "completeness": completeness(store, node_id),
    }


def completeness(store: GraphStore, node_id: str) -> dict[str, Any]:
    """Which management questions this element can and cannot answer.

    ``expected`` comes from the ontology, in both directions: an edge type whose
    domain accepts this node type (it could link outwards) and one whose range
    accepts it (something could link in). The second half matters because the
    most important question of all -- *who* owns an activity -- is recorded as
    an incoming ``Person -> Activity`` relation, so an outgoing-only check would
    call an unowned activity complete.
    """
    node = store.node(node_id)
    expectations = store.ontology.expectations_for(node.type)
    expected = expectations.by_question
    directions = expectations.directions

    present = store.edge_types_at(node_id, direction="out") | {
        t for t in store.edge_types_at(node_id, direction="in") if directions.get(t) == "in"
    }
    answered = {q: sorted(types & present) for q, types in expected.items()}
    missing = {q: sorted(types) for q, types in expected.items() if not (types & present)}
    total = len(expected) or 1
    return {
        "answered": {q: v for q, v in answered.items() if v},
        "missing": missing,
        "score": round((total - len(missing)) / total, 3),
    }


#: The links that matter most, by ontology role: the ones the KPIs measure. Each
#: is (element role, relation role, direction, what to say when it is missing).
ESSENTIAL_LINKS: tuple[tuple[str, str, str, str], ...] = (
    ("objective", "supports_objective", "in", "no supporting work"),
    ("requirement", "verifies", "in", "not verified"),
    ("risk", "mitigates", "in", "not mitigated"),
    ("activity", "responsible", "in", "no owner"),
    ("activity", "delivers_at", "out", "no milestone"),
    ("activity", "implements_process", "out", "no process"),
)


def essential_gaps(store: GraphStore) -> dict[str, Any]:
    """Elements missing a link that matters, for flagging in a list.

    ``completeness`` asks about every question the ontology could answer, which
    is right for one element's record but flags nearly everything in a list.
    This asks only for the links the KPIs hold a project to. A link the
    project's ontology does not have is not asked for.
    """
    ontology = store.ontology
    rules: list[dict[str, Any]] = []
    gaps: dict[str, list[str]] = {}
    with store.reading():
        for node_role, edge_role, direction, message in ESSENTIAL_LINKS:
            type_name, edge_type = ontology.node_role(node_role), ontology.edge_role(edge_role)
            if not type_name or not edge_type:
                continue
            nodes = store.nodes_of_type(type_name)
            missing = [n.id for n in nodes if not store.has_edge(n.id, edge_type, direction=direction)]
            rules.append(
                {
                    "type": type_name,
                    "relation": edge_type,
                    "relation_role": edge_role,
                    "direction": direction,
                    "message": message,
                    "total": len(nodes),
                    "missing": len(missing),
                }
            )
            for node_id in missing:
                gaps.setdefault(node_id, []).append(edge_type)
    return {"rules": rules, "gaps": gaps}


def related_types(store: GraphStore) -> dict[str, list[str]]:
    """For each element type, the types some relation can connect it to."""
    ontology = store.ontology
    names = [t.name for t in ontology.concrete_node_types()]
    return {
        a: [b for b in names if ontology.edges_allowed_between(a, b) or ontology.edges_allowed_between(b, a)]
        for a in names
    }


def coverage(
    store: GraphStore,
    row_type: str = "",
    column_type: str = "",
    *,
    relations: Iterable[str] | None = None,
) -> dict[str, Any]:
    """Which elements of one type are directly linked to which of another.

    With no types given it answers the question asked most: which requirements
    are covered by which activities.
    """
    ontology = store.ontology
    choices = related_types(store)
    if not row_type or not column_type:
        row_type = row_type or ontology.node_role("requirement") or next((t for t, c in choices.items() if c), "")
        options = choices.get(row_type) or []
        activity = ontology.node_role("activity")
        column_type = column_type or (activity if activity in options else (options[0] if options else ""))
    for name in (row_type, column_type):
        if name not in choices:
            raise ValidationError(f"Unknown element type '{name}'")
    if column_type not in choices[row_type]:
        raise ValidationError(f"No relation connects {row_type} and {column_type} in this project")

    offered = [(spec, "out") for spec in ontology.edges_allowed_between(row_type, column_type)]
    offered += [(spec, "in") for spec in ontology.edges_allowed_between(column_type, row_type)]
    wanted = set(relations or [])
    unknown = wanted - {spec.name for spec, _ in offered}
    if unknown:
        raise ValidationError(f"{', '.join(sorted(unknown))} does not connect {row_type} and {column_type}")
    counted = {(spec.name, direction) for spec, direction in offered if not wanted or spec.name in wanted}

    with store.reading():
        rows = sorted((n for n in store.nodes() if n.type == row_type), key=lambda n: n.label.lower())
        columns = sorted((n for n in store.nodes() if n.type == column_type), key=lambda n: n.label.lower())
        column_ids = {n.id for n in columns}
        cells: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for row in rows:
            around = [(e, "out", e.target) for e in store.out_edges(row.id)]
            around += [(e, "in", e.source) for e in store.in_edges(row.id)]
            for edge, direction, other in around:
                if other in column_ids and (edge.type, direction) in counted:
                    cells.setdefault((row.id, other), []).append(
                        {
                            "id": edge.id,
                            "type": edge.type,
                            "label": relation_wording(store, edge, forward=direction == "out"),
                        }
                    )
        row_counts: dict[str, int] = {}
        column_counts: dict[str, int] = {}
        for row_id, column_id in cells:
            row_counts[row_id] = row_counts.get(row_id, 0) + 1
            column_counts[column_id] = column_counts.get(column_id, 0) + 1
        return {
            "row_type": row_type,
            "column_type": column_type,
            "choices": choices,
            "relations": [
                {
                    "type": spec.name,
                    "label": spec.label if direction == "out" else (spec.inverse_label or f"← {spec.label}"),
                    "direction": direction,
                    "counted": (spec.name, direction) in counted,
                }
                for spec, direction in offered
            ],
            "rows": [{**_node_brief(store, n), "links": row_counts.get(n.id, 0)} for n in rows],
            "columns": [{**_node_brief(store, n), "links": column_counts.get(n.id, 0)} for n in columns],
            "cells": [{"row": r, "column": c, "links": links} for (r, c), links in cells.items()],
            "covered_rows": len(row_counts),
            "covered_columns": len(column_counts),
        }


#: Partial routes a path search may look at. Ordinary searches need a few
#: thousand; this stops a dense graph from holding the server for minutes.
MAX_PATH_STEPS = 50_000


def _distances_to(store: GraphStore, target: str, *, max_depth: int, directed: bool) -> dict[str, int]:
    """How many steps each element is from ``target``, up to ``max_depth``."""
    distance = {target: 0}
    queue = deque([target])
    while queue:
        current = queue.popleft()
        if distance[current] >= max_depth:
            continue
        neighbours = [e.source for e in store.in_edges(current)]
        if not directed:
            neighbours += [e.target for e in store.out_edges(current)]
        for other in neighbours:
            if other not in distance:
                distance[other] = distance[current] + 1
                queue.append(other)
    return distance


def search_paths(
    store: GraphStore,
    source: str,
    target: str,
    *,
    max_depth: int = 6,
    max_paths: int = 25,
    directed: bool = True,
) -> dict[str, Any]:
    """Distinct routes between two elements, shortest first.

    ``truncated`` says there may be more than the ones returned: either
    ``max_paths`` was reached or the search was cut short.
    """
    store.node(source)
    store.node(target)
    found: list[dict[str, Any]] = []
    if source == target:
        return {"paths": found, "truncated": False}
    with store.reading():
        # Knowing how far everything is from the target, a route that can no
        # longer reach it in time is dropped at once instead of being explored.
        remaining = _distances_to(store, target, max_depth=max_depth, directed=directed)
        queue: deque[tuple[str, list[Edge], set[str]]] = deque([(source, [], {source})])
        steps = 0
        while queue:
            current, trail, visited = queue.popleft()
            step = list(store.out_edges(current))
            if not directed:
                step += list(store.in_edges(current))
            for edge in step:
                other = edge.target if edge.source == current else edge.source
                if other in visited or len(trail) + 1 + remaining.get(other, max_depth + 1) > max_depth:
                    continue
                steps += 1
                new_trail = [*trail, edge]
                if other == target:
                    if len(found) >= max_paths:
                        return {"paths": found, "truncated": True}
                    found.append(_describe_path(store, source, new_trail))
                    continue
                if steps >= MAX_PATH_STEPS:
                    return {"paths": found, "truncated": True}
                queue.append((other, new_trail, visited | {other}))
    return {"paths": found, "truncated": False}


def paths(store: GraphStore, source: str, target: str, **options: Any) -> list[dict[str, Any]]:
    """The routes alone; see :func:`search_paths`."""
    return search_paths(store, source, target, **options)["paths"]


def _describe_path(store: GraphStore, source: str, trail: list[Edge]) -> dict[str, Any]:
    nodes = _path_nodes(source, trail)
    return {
        "length": len(trail),
        "edges": [
            {**_edge_brief(store, edge), "wording": relation_wording(store, edge, forward=edge.source == from_id)}
            for edge, from_id in zip(trail, nodes, strict=False)
        ],
        "nodes": [_node_brief(store, store.node(i)) for i in nodes],
    }


def _path_nodes(source: str, trail: list[Edge]) -> list[str]:
    nodes = [source]
    current = source
    for edge in trail:
        current = edge.target if edge.source == current else edge.source
        nodes.append(current)
    return nodes


def impact(store: GraphStore, node_id: str, *, direction: str = "out", max_depth: int = 8) -> dict[str, Any]:
    """What is affected if this element changes (or what it depends on)."""
    reached = reachable_set(store, node_id, direction=direction, max_depth=max_depth)
    reached.discard(node_id)
    by_type: dict[str, list[dict[str, Any]]] = {}
    for element_id in sorted(reached):
        node = store.node(element_id)
        by_type.setdefault(node.type, []).append(_node_brief(store, node))
    return {
        "root": _node_brief(store, store.node(node_id)),
        "direction": direction,
        "total": len(reached),
        "by_type": by_type,
    }


def orphans(store: GraphStore) -> list[dict[str, Any]]:
    """Elements with no relations at all -- usually an import or authoring gap."""
    return [_node_brief(store, n) for n in store.nodes() if store.degree(n.id) == 0]


def cycles(store: GraphStore, edge_types: Iterable[str] | None = None, *, limit: int = 20) -> list[list[str]]:
    """Detect directed cycles, e.g. circular activity dependencies."""
    # One snapshot of the adjacency rather than a locked out_edges call per node.
    outgoing = store.adjacency(edge_types)
    colour: dict[str, int] = {}
    found: list[list[str]] = []

    def visit(start: str) -> None:
        stack: list[tuple[str, list[Edge]]] = [(start, list(outgoing.get(start, ())))]
        trail: list[str] = [start]
        colour[start] = 1
        while stack:
            if len(found) >= limit:
                return
            current, pending = stack[-1]
            if not pending:
                colour[current] = 2
                stack.pop()
                trail.pop()
                continue
            edge = pending.pop()
            nxt = edge.target
            state = colour.get(nxt, 0)
            if state == 1:
                cycle = trail[trail.index(nxt) :] + [nxt] if nxt in trail else [nxt, current]
                found.append(cycle)
            elif state == 0:
                colour[nxt] = 1
                trail.append(nxt)
                stack.append((nxt, list(outgoing.get(nxt, ()))))

    for node in store.nodes():
        if colour.get(node.id, 0) == 0:
            visit(node.id)
    return found


def group_by_property(store: GraphStore, type_name: str, property_name: str) -> dict[str, list[dict[str, Any]]]:
    """Bucket nodes of a type by one property -- the basis of the board views."""
    buckets: dict[str, list[dict[str, Any]]] = {}
    for node in store.nodes_of_type(type_name):
        key = str(node.properties.get(property_name) or "(unset)")
        buckets.setdefault(key, []).append(_node_brief(store, node))
    return buckets


def related_through(store: GraphStore, node_id: str, chain: list[str]) -> list[dict[str, Any]]:
    """Follow a declared trace path. A ``~`` prefix walks that step backwards."""
    frontier = {node_id}
    for step in chain:
        backwards = step.startswith("~")
        edge_type = step.lstrip("~")
        nxt: set[str] = set()
        for element_id in frontier:
            edges = store.in_edges(element_id, [edge_type]) if backwards else store.out_edges(element_id, [edge_type])
            for edge in edges:
                nxt.add(edge.source if backwards else edge.target)
        frontier = nxt
        if not frontier:
            break
    return [_node_brief(store, store.node(i)) for i in sorted(frontier)]

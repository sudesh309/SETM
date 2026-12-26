"""Graph store mutations and traversal."""

from __future__ import annotations

import pytest

from setm.errors import ConflictError, NotFoundError, ValidationError
from setm.graph import query


def add_activity(store, name="Do the thing", node_id=None):
    return store.add_node("Activity", {"name": name}, node_id=node_id, actor="tester")


def test_add_and_fetch(empty_store):
    node = add_activity(empty_store, node_id="a1")
    assert empty_store.node("a1") is node
    assert empty_store.node_count == 1
    assert node.provenance.created_by == "tester"


def test_duplicate_id_is_rejected(empty_store):
    add_activity(empty_store, node_id="a1")
    with pytest.raises(ConflictError):
        add_activity(empty_store, node_id="a1")


def test_missing_node_raises(empty_store):
    with pytest.raises(NotFoundError):
        empty_store.node("nope")


def test_update_bumps_revision_and_merges(empty_store):
    node = add_activity(empty_store, node_id="a1")
    empty_store.update_node("a1", {"status": "in_progress"}, actor="tester")
    assert node.properties["name"] == "Do the thing"
    assert node.properties["status"] == "in_progress"
    assert node.provenance.revision == 2


def test_update_with_stale_revision_conflicts(empty_store):
    add_activity(empty_store, node_id="a1")
    empty_store.update_node("a1", {"status": "in_progress"})
    with pytest.raises(ConflictError, match="changed since"):
        empty_store.update_node("a1", {"status": "done"}, expected_revision=1)


def test_null_clears_a_property(empty_store):
    add_activity(empty_store, node_id="a1")
    empty_store.update_node("a1", {"notes": "temporary"})
    empty_store.update_node("a1", {"notes": None})
    assert "notes" not in empty_store.node("a1").properties


def test_cardinality_one_owner_per_activity(empty_store):
    empty_store.add_node("Person", {"name": "A"}, node_id="p1")
    empty_store.add_node("Person", {"name": "B"}, node_id="p2")
    add_activity(empty_store, node_id="a1")
    empty_store.add_edge("RESPONSIBLE_FOR", "p1", "a1")
    with pytest.raises(ValidationError, match="one_to_many"):
        empty_store.add_edge("RESPONSIBLE_FOR", "p2", "a1")


def test_parameter_link_only_connects_parameters(empty_store):
    empty_store.add_node("Parameter", {"name": "GSD"}, node_id="par1")
    empty_store.add_node("Parameter", {"name": "Mass budget"}, node_id="par2")
    empty_store.add_edge("PARAMETER_LINK", "par1", "par2")  # does not raise

    add_activity(empty_store, node_id="a1")
    with pytest.raises(ValidationError, match="cannot start"):
        empty_store.add_edge("PARAMETER_LINK", "a1", "par2")


def test_duplicate_relation_is_rejected(empty_store):
    empty_store.add_node("Person", {"name": "A"}, node_id="p1")
    add_activity(empty_store, node_id="a1")
    empty_store.add_edge("RESPONSIBLE_FOR", "p1", "a1")
    with pytest.raises(ConflictError, match="already links"):
        empty_store.add_edge("RESPONSIBLE_FOR", "p1", "a1")


def test_self_relation_is_rejected(empty_store):
    add_activity(empty_store, node_id="a1")
    with pytest.raises(ValidationError, match="cannot be related to itself"):
        empty_store.add_edge("DEPENDS_ON", "a1", "a1")


def test_delete_cascades_relations(empty_store):
    empty_store.add_node("Person", {"name": "A"}, node_id="p1")
    add_activity(empty_store, node_id="a1")
    empty_store.add_edge("RESPONSIBLE_FOR", "p1", "a1")
    result = empty_store.delete_node("a1")
    assert len(result["deleted_edges"]) == 1
    assert empty_store.edge_count == 0
    assert empty_store.node_count == 1


def test_delete_without_cascade_refuses_when_linked(empty_store):
    empty_store.add_node("Person", {"name": "A"}, node_id="p1")
    add_activity(empty_store, node_id="a1")
    empty_store.add_edge("RESPONSIBLE_FOR", "p1", "a1")
    with pytest.raises(ConflictError, match="still has"):
        empty_store.delete_node("a1", cascade=False)


def test_retype_refuses_when_it_would_break_a_relation(empty_store):
    empty_store.add_node("Person", {"name": "A"}, node_id="p1")
    add_activity(empty_store, node_id="a1")
    empty_store.add_edge("RESPONSIBLE_FOR", "p1", "a1")
    with pytest.raises(ValidationError, match="would become invalid"):
        empty_store.retype_node("a1", "Milestone")


def test_retype_succeeds_when_relations_still_fit(empty_store):
    add_activity(empty_store, node_id="a1")
    empty_store.retype_node("a1", "Deliverable")
    assert empty_store.node("a1").type == "Deliverable"
    assert empty_store.nodes_of_type("Activity") == []


def test_dangling_edges_are_dropped_on_load(ontology):
    from setm.graph.store import GraphStore
    from setm.model import Edge, GraphDocument, Node

    document = GraphDocument(
        nodes=[Node(id="a", type="Activity", properties={"name": "A"})],
        edges=[Edge(id="e", type="DEPENDS_ON", source="a", target="ghost")],
    )
    store = GraphStore(document, ontology)
    assert store.edge_count == 0


def test_subtype_search_includes_children(demo_store):
    # Everything concrete extends Thing in the shipped ontology.
    assert len(demo_store.nodes_of_type("Thing")) == demo_store.node_count


# -- traversal --------------------------------------------------------------

def test_neighbourhood_respects_depth(demo_store):
    near = query.neighbourhood(demo_store, "act.mtf", depth=1)
    far = query.neighbourhood(demo_store, "act.mtf", depth=2)
    assert len(near["nodes"]) < len(far["nodes"])
    assert near["root"] == "act.mtf"


def test_neighbourhood_limit_flags_truncation(demo_store):
    result = query.neighbourhood(demo_store, "act.mtf", depth=4, limit=5)
    assert result["truncated"] is True
    assert len(result["nodes"]) <= 5


def test_trace_groups_by_question(demo_store):
    trace = query.trace(demo_store, "act.mtf")
    assert set(trace["questions"]) >= {"who", "when", "why", "how", "what"}
    assert trace["completeness"]["score"] == 1.0


def test_completeness_flags_a_missing_owner(demo_store):
    demo_store.add_node("Activity", {"name": "Orphan work"}, node_id="act.orphan")
    result = query.completeness(demo_store, "act.orphan")
    assert "who" in result["missing"]
    assert "RESPONSIBLE_FOR" in result["missing"]["who"]
    assert result["score"] == 0.0


def test_paths_finds_person_to_objective(demo_store):
    found = query.paths(demo_store, "per.laurent", "obj.gsd", max_depth=4)
    assert found
    assert found[0]["nodes"][0]["id"] == "per.laurent"
    assert found[0]["nodes"][-1]["id"] == "obj.gsd"
    assert found[0]["length"] <= found[-1]["length"]


def test_impact_is_directional(demo_store):
    downstream = query.impact(demo_store, "act.arch", direction="out")
    upstream = query.impact(demo_store, "act.arch", direction="in")
    assert downstream["total"] > 0
    assert upstream["total"] > 0
    assert downstream["by_type"] != upstream["by_type"]


def test_cycles_are_detected(empty_store):
    for name in "abc":
        add_activity(empty_store, node_id=f"act.{name}")
    empty_store.add_edge("DEPENDS_ON", "act.a", "act.b")
    empty_store.add_edge("DEPENDS_ON", "act.b", "act.c")
    empty_store.add_edge("DEPENDS_ON", "act.c", "act.a")
    found = query.cycles(empty_store, ["DEPENDS_ON"])
    assert found and len(found[0]) >= 3


def test_demo_has_no_dependency_cycles(demo_store):
    assert query.cycles(demo_store, ["DEPENDS_ON"]) == []


def test_orphans_are_reported(empty_store):
    add_activity(empty_store, node_id="lonely")
    assert [o["id"] for o in query.orphans(empty_store)] == ["lonely"]


def test_related_through_walks_a_declared_chain(demo_store):
    owners = query.related_through(demo_store, "ms.pdr", ["~DELIVERS_AT", "~RESPONSIBLE_FOR"])
    assert {o["id"] for o in owners} >= {"per.mehta", "per.laurent"}


def test_related_through_backwards_step_differs_from_forwards(demo_store):
    forwards = query.related_through(demo_store, "act.mtf", ["DELIVERS_AT"])
    backwards = query.related_through(demo_store, "ms.pdr", ["~DELIVERS_AT"])
    assert [n["id"] for n in forwards] == ["ms.pdr"]
    assert "act.mtf" in {n["id"] for n in backwards}


def test_group_by_property_buckets_activities(demo_store):
    buckets = query.group_by_property(demo_store, "Activity", "status")
    assert "in_progress" in buckets
    assert sum(len(v) for v in buckets.values()) == len(demo_store.nodes_of_type("Activity"))


def test_cardinality_check_does_not_rescan_the_whole_edge_type(empty_store, monkeypatch):
    """Guards the bulk-import path against going quadratic again.

    The store must hand the cardinality check only the edges incident on the new
    edge's own endpoints. Asserting on the *size of that candidate set* is exact
    and machine-independent, unlike a wall-clock budget.
    """
    from setm.graph import store as store_module

    inspected: list[int] = []
    original = store_module.cardinality_conflict

    def counting(ontology, candidate, existing):
        existing = list(existing)
        inspected.append(len(existing))
        return original(ontology, candidate, existing)

    monkeypatch.setattr(store_module, "cardinality_conflict", counting)

    # One milestone with many activities delivering at it: DELIVERS_AT is
    # many_to_one, so a naive implementation would scan every prior edge.
    empty_store.add_node("Milestone", {"name": "PDR"}, node_id="ms")
    for index in range(300):
        empty_store.add_node("Activity", {"name": f"A{index}"}, node_id=f"a{index}")
        empty_store.add_edge("DELIVERS_AT", f"a{index}", "ms")

    assert len(inspected) == 300
    # Each activity has at most one outgoing DELIVERS_AT, so the candidate set
    # never grows with the number of edges already on the milestone.
    assert max(inspected) <= 1


def test_cardinality_still_enforced_at_scale(empty_store):
    empty_store.add_node("Person", {"name": "Owner"}, node_id="p1")
    empty_store.add_node("Person", {"name": "Other"}, node_id="p2")
    for index in range(200):
        empty_store.add_node("Activity", {"name": f"A{index}"}, node_id=f"a{index}")
        empty_store.add_edge("RESPONSIBLE_FOR", "p1", f"a{index}")

    with pytest.raises(ValidationError, match="one_to_many"):
        empty_store.add_edge("RESPONSIBLE_FOR", "p2", "a150")
    assert empty_store.edge_count == 200


# -- gaps, coverage and routes ----------------------------------------------- #


def test_essential_gaps_match_the_kpis(demo_store):
    from setm.kpi.metrics import compute_kpis

    kpis = {k["id"]: k for k in compute_kpis(demo_store)["kpis"]}
    missing = {r["relation_role"]: r["missing"] for r in query.essential_gaps(demo_store)["rules"]}
    assert missing["supports_objective"] == len(kpis["objective_coverage"]["detail"]["uncovered"])
    assert missing["verifies"] == len(kpis["verification_coverage"]["detail"]["unverified"])
    assert missing["responsible"] == len(kpis["activity_ownership"]["detail"]["unassigned"])
    assert missing["delivers_at"] == len(kpis["milestone_anchoring"]["detail"]["unanchored"])


def test_essential_gaps_flag_only_what_matters(demo_store):
    """Every deliverable of the example lacks some link; none of those is essential."""
    flagged = {demo_store.node(i).type for i in query.essential_gaps(demo_store)["gaps"]}
    assert flagged <= {"Objective", "Requirement", "Risk", "Activity"}


def test_a_gap_closes_when_the_link_is_made(empty_store):
    empty_store.add_node("Requirement", {"name": "Mass limit"}, node_id="r")
    add_activity(empty_store, node_id="a")
    assert query.essential_gaps(empty_store)["gaps"]["r"] == ["VERIFIES"]
    empty_store.add_edge("VERIFIES", "a", "r")
    assert "r" not in query.essential_gaps(empty_store)["gaps"]


def test_coverage_opens_on_requirements_by_activities(demo_store):
    grid = query.coverage(demo_store)
    assert (grid["row_type"], grid["column_type"]) == ("Requirement", "Activity")
    for cell in grid["cells"]:
        assert all(demo_store.edge(link["id"]) for link in cell["links"])
    assert sum(r["links"] for r in grid["rows"]) == sum(c["links"] for c in grid["columns"]) == len(grid["cells"])
    assert grid["covered_rows"] == sum(1 for r in grid["rows"] if r["links"])


def test_coverage_agrees_with_the_verification_kpi(demo_store):
    """Activities and deliverables both verify; together they are what the KPI counts."""
    from setm.kpi.metrics import compute_kpis

    covered = set()
    for column in ("Activity", "Deliverable"):
        covered |= {c["row"] for c in query.coverage(demo_store, "Requirement", column, relations=["VERIFIES"])["cells"]}
    detail = next(k for k in compute_kpis(demo_store)["kpis"] if k["id"] == "verification_coverage")["detail"]
    assert len(covered) == detail["total"] - len(detail["unverified"])


def test_coverage_reads_the_same_from_either_side(demo_store):
    one = {(c["row"], c["column"]) for c in query.coverage(demo_store, "Requirement", "Activity")["cells"]}
    other = {(c["column"], c["row"]) for c in query.coverage(demo_store, "Activity", "Requirement")["cells"]}
    assert one == other and one


def test_coverage_refuses_types_nothing_connects(demo_store):
    with pytest.raises(ValidationError, match="No relation connects"):
        query.coverage(demo_store, "Requirement", "Person")
    with pytest.raises(ValidationError, match="Unknown element type"):
        query.coverage(demo_store, "Requirement", "Nope")
    with pytest.raises(ValidationError, match="does not connect"):
        query.coverage(demo_store, "Requirement", "Activity", relations=["CONTAINS"])


def test_routes_are_found_against_the_arrows_and_say_so(empty_store):
    empty_store.add_node("Requirement", {"name": "Mass limit"}, node_id="r")
    empty_store.add_node("Milestone", {"name": "PDR"}, node_id="m")
    add_activity(empty_store, node_id="a")
    empty_store.add_edge("VERIFIES", "a", "r")
    empty_store.add_edge("DELIVERS_AT", "a", "m")
    assert query.paths(empty_store, "r", "m") == []
    (route,) = query.paths(empty_store, "r", "m", directed=False)
    assert [n["id"] for n in route["nodes"]] == ["r", "a", "m"]
    verifies = empty_store.ontology.edge_types["VERIFIES"]
    assert route["edges"][0]["wording"] == (verifies.inverse_label or f"← {verifies.label}")
    assert route["edges"][1]["wording"] == empty_store.ontology.edge_types["DELIVERS_AT"].label


def brute_force_routes(store, source, target, depth):
    routes, stack = set(), [(source, (), {source})]
    while stack:
        current, trail, visited = stack.pop()
        for edge in store.incident_edges(current):
            other = edge.target if edge.source == current else edge.source
            if other in visited:
                continue
            if other == target:
                routes.add((*trail, edge.id))
            elif len(trail) + 1 < depth:
                stack.append((other, (*trail, edge.id), visited | {other}))
    return routes


def test_pruning_loses_no_route(demo_store):
    ids = {t: next(n.id for n in demo_store.nodes() if n.type == t) for t in ("Requirement", "Milestone", "Person")}
    for source, target in (("Requirement", "Milestone"), ("Person", "Requirement")):
        result = query.search_paths(
            demo_store, ids[source], ids[target], max_depth=4, max_paths=10_000, directed=False
        )
        found = [tuple(e["id"] for e in p["edges"]) for p in result["paths"]]
        assert set(found) == brute_force_routes(demo_store, ids[source], ids[target], 4)
        assert len(found) == len(set(found)) and not result["truncated"]
        assert [len(r) for r in found] == sorted(len(r) for r in found)


def test_a_dense_graph_cannot_hold_the_search(empty_store, monkeypatch):
    """Every activity depends on every other: far more routes than can be listed."""
    monkeypatch.setattr(query, "MAX_PATH_STEPS", 2_000)
    for i in range(16):
        add_activity(empty_store, name=f"A{i}", node_id=f"a{i}")
    for i in range(16):
        for j in range(i + 1, 16):
            empty_store.add_edge("DEPENDS_ON", f"a{i}", f"a{j}")
    result = query.search_paths(empty_store, "a0", "a15", directed=False, max_paths=10**9, max_depth=8)
    assert result["truncated"] and result["paths"][0]["length"] == 1
    few = query.search_paths(empty_store, "a0", "a15", directed=False, max_paths=3)
    assert few["truncated"] and len(few["paths"]) == 3

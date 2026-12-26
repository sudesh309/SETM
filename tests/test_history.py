"""Undo and redo: every write can be taken back, exactly, and put back again."""

from __future__ import annotations

import pytest

from setm.errors import ConflictError, ValidationError
from setm.graph.history import HISTORY_LIMIT


def content(store):
    """Everything a person would see, leaving out provenance and revisions."""
    nodes = {n.id: (n.type, dict(n.properties)) for n in store.nodes()}
    edges = {e.id: (e.type, e.source, e.target, dict(e.properties)) for e in store.edges()}
    project = {k: v for k, v in store.project.to_dict().items() if k != "profile"}
    return nodes, edges, project


def indices(store):
    """The lookups built alongside the graph, which must follow every undo."""
    ids = [n.id for n in store.nodes()]
    return (
        {i: sorted(e.id for e in store.out_edges(i)) for i in ids},
        {i: sorted(e.id for e in store.in_edges(i)) for i in ids},
        store.stats()["nodes_by_type"],
        store.stats()["edges_by_type"],
    )


@pytest.fixture
def small(empty_store):
    store = empty_store
    store.add_node("Person", {"name": "Ann"}, node_id="ann")
    store.add_node("Person", {"name": "Raj"}, node_id="raj")
    store.add_node("Activity", {"name": "Weigh it", "status": "not_started", "notes": "check scale"}, node_id="weigh")
    store.add_node("Requirement", {"name": "Mass limit"}, node_id="mass")
    store.add_node("Milestone", {"name": "PDR"}, node_id="pdr")
    store.add_edge("RESPONSIBLE_FOR", "ann", "weigh", {"allocation_percent": 50}, edge_id="own")
    store.add_edge("VERIFIES", "weigh", "mass", edge_id="ver")
    return store


WRITES = {
    "add element": lambda s: s.add_node("Risk", {"name": "Late"}, node_id="late"),
    "edit element": lambda s: s.update_node("weigh", {"status": "done", "notes": "ok"}),
    "clear a value": lambda s: s.update_node("weigh", {"notes": None}),
    "change type": lambda s: s.retype_node("pdr", "Risk"),
    "delete element and its links": lambda s: s.delete_node("weigh"),
    "add link": lambda s: s.add_edge("DELIVERS_AT", "weigh", "pdr", edge_id="due"),
    "edit link values": lambda s: s.update_edge("own", {"allocation_percent": 80}),
    "point link elsewhere": lambda s: s.update_edge("own", {}, source="raj"),
    "change link type": lambda s: s.update_edge("own", {}, type_name="ACCOUNTABLE_FOR"),
    "delete link": lambda s: s.delete_edge("own"),
    "edit project": lambda s: s.update_project({"name": "Renamed", "phase": "B"}),
}


@pytest.mark.parametrize("name", WRITES)
def test_undo_and_redo_restore_exactly(small, name):
    before, before_indices = content(small), indices(small)
    WRITES[name](small)
    after, after_indices = content(small), indices(small)
    assert after != before
    for _ in range(2):  # and again: nothing may be shared between the copies
        small.undo()
        assert (content(small), indices(small)) == (before, before_indices)
        small.redo()
        assert (content(small), indices(small)) == (after, after_indices)


def test_a_whole_session_unwinds_in_order(small):
    states = [content(small)]
    for write in ("edit element", "add link", "edit link values", "edit project", "delete element and its links"):
        WRITES[write](small)
        states.append(content(small))
    for expected in reversed(states[:-1]):
        small.undo()
        assert content(small) == expected
    for expected in states[1:]:
        small.redo()
        assert content(small) == expected


def test_a_new_change_ends_redo(small):
    WRITES["edit element"](small)
    small.undo()
    WRITES["add element"](small)
    assert small.history()["redo"] is None
    with pytest.raises(ConflictError, match="nothing to redo"):
        small.redo()


def test_nothing_to_undo(empty_store):
    assert empty_store.history() == {"undo": None, "redo": None}
    with pytest.raises(ConflictError, match="nothing to undo"):
        empty_store.undo()


def test_undo_of_a_named_change_refuses_once_something_newer_happened(small):
    with small.change() as mine:
        small.delete_node("pdr")
    WRITES["edit element"](small)
    state = content(small)
    with pytest.raises(ConflictError, match="Something else has changed since"):
        small.undo(mine.id)
    assert content(small) == state


def test_grouped_writes_are_one_step(small):
    before, revision = content(small), small.revision
    with small.change("Two things"):
        small.update_node("weigh", {"status": "done"})
        small.add_edge("DELIVERS_AT", "weigh", "pdr")
    assert small.revision == revision + 1
    assert small.history()["undo"]["label"] == "Two things"
    small.undo()
    assert content(small) == before


def test_a_failed_group_changes_nothing(small):
    before, before_indices = content(small), indices(small)
    revision, latest = small.revision, small.history()
    small.dirty = False
    with pytest.raises(ValidationError), small.change():
        small.delete_node("weigh")
        small.update_node("mass", {"name": "Changed"})
        small.add_edge("RESPONSIBLE_FOR", "mass", "pdr")  # not allowed by the ontology
    assert (content(small), indices(small)) == (before, before_indices)
    assert (small.revision, small.dirty, small.history()) == (revision, False, latest)


def test_a_write_that_alters_nothing_is_not_a_step(small):
    latest = small.history()["undo"]
    with small.change() as change:
        small.update_node("weigh", {"status": "not_started"})
    assert change.id is None
    assert small.history()["undo"] == latest


def test_element_revisions_only_move_forward(small):
    """A page holding an undone version must be told so, not have its write accepted."""
    seen = [small.node("weigh").provenance.revision]
    small.update_node("weigh", {"status": "done"})
    seen.append(small.node("weigh").provenance.revision)
    small.undo(actor="ann")
    seen.append(small.node("weigh").provenance.revision)
    small.delete_node("weigh")
    small.undo()
    seen.append(small.node("weigh").provenance.revision)
    assert seen == sorted(set(seen))
    with pytest.raises(ConflictError, match="changed since"):
        small.update_node("weigh", {"status": "done"}, expected_revision=seen[1])


def test_redoing_an_add_does_not_reuse_a_revision(small):
    small.add_node("Risk", {"name": "Late"}, node_id="late")
    small.update_node("late", {"name": "Very late"})
    small.undo()
    used = small.node("late").provenance.revision
    small.undo()
    small.redo()
    assert small.node("late").provenance.revision > used


def test_undo_says_who_did_it_and_keeps_who_created(small):
    small.add_node("Risk", {"name": "Late"}, node_id="late", actor="ann")
    small.delete_node("late", actor="raj")
    small.undo(actor="raj")
    provenance = small.node("late").provenance
    assert (provenance.created_by, provenance.updated_by) == ("ann", "raj")


def test_search_follows_undo(small):
    small.find_nodes(text="weigh")  # builds the cached search text
    small.update_node("weigh", {"name": "Balance check"})
    small.undo()
    assert [n.id for n in small.find_nodes(text="weigh it")] == ["weigh"]
    assert small.find_nodes(text="balance") == []


def test_history_is_bounded(empty_store):
    for i in range(HISTORY_LIMIT + 20):
        empty_store.add_node("Risk", {"name": f"Risk {i}"})
    for _ in range(HISTORY_LIMIT):
        empty_store.undo()
    assert empty_store.node_count == 20
    with pytest.raises(ConflictError):
        empty_store.undo()


# -- editing relations ------------------------------------------------------- #


def test_a_relation_keeps_its_identity_when_edited(small):
    edge = small.update_edge("own", {}, source="raj", actor="ann")
    assert (edge.id, edge.source, edge.properties["allocation_percent"]) == ("own", "raj", 50)
    assert [e.id for e in small.out_edges("raj")] == ["own"]
    assert small.out_edges("ann") == []


def test_changing_a_relations_type_drops_values_the_new_type_does_not_have(small):
    assert "allocation_percent" not in small.update_edge("own", {}, type_name="ACCOUNTABLE_FOR").properties


def test_relation_edits_obey_the_ontology(small):
    small.add_node("Activity", {"name": "Ship it"}, node_id="ship")
    small.add_edge("RESPONSIBLE_FOR", "raj", "ship", edge_id="own2")
    small.add_edge("ACCOUNTABLE_FOR", "ann", "weigh", edge_id="acc")
    small.add_edge("ACCOUNTABLE_FOR", "raj", "weigh", edge_id="acc2")
    before, before_indices = content(small), indices(small)
    with pytest.raises(ValidationError):  # a requirement cannot be responsible
        small.update_edge("own", {}, source="mass")
    with pytest.raises(ValidationError, match="one_to_many"):  # already has an owner
        small.update_edge("own2", {}, target="weigh")
    with pytest.raises(ConflictError, match="already links"):
        small.update_edge("acc2", {}, source="ann")
    with pytest.raises(ValidationError, match="itself"):
        small.update_edge("own", {}, target="ann")
    assert (content(small), indices(small)) == (before, before_indices)

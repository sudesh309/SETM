"""API routes, exercised through dispatch() so no socket is needed."""

from __future__ import annotations

import json

import pytest

from setm.api.routes import Request, dispatch, require_token


def call(workspace, method, path, body=None, **query):
    request = Request(
        method=method,
        path=path,
        query={k: [str(v)] for k, v in query.items()},
        body=body,
        headers={"x-setm-user": "tester"},
    )
    return dispatch(workspace, request)


def test_health_reports_storage_and_ontology(workspace):
    response = call(workspace, "GET", "/api/health")
    assert response.status == 200
    assert response.body["storage"]["scheme"] == "memory"
    assert response.body["ontology"]["id"] == "aerospace-se-core"


def test_unknown_route_is_404(workspace):
    assert call(workspace, "GET", "/api/nope").status == 404


def test_wrong_method_reports_what_is_allowed(workspace):
    response = call(workspace, "DELETE", "/api/health")
    assert response.status == 404
    assert "GET" in response.body["error"]["message"]


def test_create_read_update_delete_node(workspace):
    created = call(workspace, "POST", "/api/nodes", {"type": "Activity", "properties": {"name": "Write the plan"}})
    assert created.status == 201
    node_id = created.body["id"]
    assert created.body["provenance"]["created_by"] == "tester"

    fetched = call(workspace, "GET", f"/api/nodes/{node_id}")
    assert fetched.body["properties"]["name"] == "Write the plan"

    updated = call(workspace, "PATCH", f"/api/nodes/{node_id}", {"properties": {"status": "in_progress"}})
    assert updated.body["properties"]["status"] == "in_progress"

    deleted = call(workspace, "DELETE", f"/api/nodes/{node_id}")
    assert deleted.body["deleted_node"] == node_id
    assert call(workspace, "GET", f"/api/nodes/{node_id}").status == 404


def test_validation_error_becomes_422(workspace):
    response = call(workspace, "POST", "/api/nodes", {"type": "Activity", "properties": {}})
    assert response.status == 422
    assert response.body["error"]["code"] == "validation_error"
    assert response.body["error"]["issues"]


def test_unknown_type_is_rejected(workspace):
    response = call(workspace, "POST", "/api/nodes", {"type": "Wormhole", "properties": {"name": "x"}})
    assert response.status == 400
    assert "Unknown node type" in response.body["error"]["message"]


def test_node_without_type_is_rejected(workspace):
    assert call(workspace, "POST", "/api/nodes", {"properties": {"name": "x"}}).status == 422


def test_edge_creation_and_constraints(workspace):
    person = call(workspace, "POST", "/api/nodes", {"type": "Person", "properties": {"name": "Ada"}}).body
    activity = call(workspace, "POST", "/api/nodes", {"type": "Activity", "properties": {"name": "Task"}}).body

    ok = call(workspace, "POST", "/api/edges", {"type": "RESPONSIBLE_FOR", "source": person["id"], "target": activity["id"]})
    assert ok.status == 201

    reversed_edge = call(
        workspace, "POST", "/api/edges",
        {"type": "RESPONSIBLE_FOR", "source": activity["id"], "target": person["id"]},
    )
    assert reversed_edge.status == 422
    assert "cannot start at" in reversed_edge.body["error"]["message"]


def test_edge_to_missing_node_is_404(workspace):
    activity = call(workspace, "POST", "/api/nodes", {"type": "Activity", "properties": {"name": "T"}}).body
    response = call(workspace, "POST", "/api/edges", {"type": "DEPENDS_ON", "source": activity["id"], "target": "ghost"})
    assert response.status == 404


def test_allowed_edges_is_filtered_by_source_type(workspace):
    response = call(workspace, "GET", "/api/edges/allowed", source_type="Activity")
    names = {e["name"] for e in response.body["edge_types"]}
    assert "DELIVERS_AT" in names
    assert "RESPONSIBLE_FOR" not in names  # that starts at a Person
    delivers = next(e for e in response.body["edge_types"] if e["name"] == "DELIVERS_AT")
    assert delivers["valid_targets"] == ["Milestone"]


def test_trace_and_context(demo_workspace):
    trace = call(demo_workspace, "GET", "/api/nodes/act.mtf/trace")
    assert trace.status == 200
    assert "who" in trace.body["questions"]

    context = call(demo_workspace, "GET", "/api/nodes/act.mtf/context", depth=1)
    assert context.body["root"] == "act.mtf"
    assert len(context.body["nodes"]) > 1


def test_paths_requires_both_endpoints(demo_workspace):
    assert call(demo_workspace, "GET", "/api/paths", source="act.mtf").status == 422
    found = call(demo_workspace, "GET", "/api/paths", source="per.laurent", target="obj.gsd")
    assert found.body["count"] > 0


def test_board_view_groups_by_status(demo_workspace):
    response = call(demo_workspace, "GET", "/api/views/board", type="Activity", group_by="status")
    assert "in_progress" in response.body["columns"]


def test_trace_path_view(demo_workspace):
    response = call(demo_workspace, "GET", "/api/views/trace-path/milestone_to_owners", node="ms.pdr")
    assert response.status == 200
    assert response.body["results"]
    assert call(demo_workspace, "GET", "/api/views/trace-path/nonsense", node="ms.pdr").status == 404


def test_kpi_report_and_sections(demo_workspace):
    report = call(demo_workspace, "GET", "/api/kpi")
    assert report.body["health_score"]["value"] is not None
    assert {k["id"] for k in report.body["kpis"]} >= {"objective_coverage", "activity_ownership"}

    milestones = call(demo_workspace, "GET", "/api/kpi", section="milestone_load")
    assert milestones.body["items"][0]["gate"] == "SRR"

    assert call(demo_workspace, "GET", "/api/kpi", section="nonsense").status == 422


def test_app_kpi_and_prometheus(demo_workspace):
    call(demo_workspace, "GET", "/api/health")
    app_kpi = call(demo_workspace, "GET", "/api/kpi/app")
    assert app_kpi.body["summary"]["requests_total"] > 0
    assert "operations" in app_kpi.body

    metrics = call(demo_workspace, "GET", "/metrics")
    assert metrics.content_type.startswith("text/plain")
    assert "setm_http_requests" in metrics.body


def test_validate_endpoint(demo_workspace):
    response = call(demo_workspace, "GET", "/api/validate")
    assert response.body["valid"] is True
    assert response.body["node_count"] > 0


def test_export_formats(demo_workspace):
    assert call(demo_workspace, "GET", "/api/export", format="json").body["nodes"]
    turtle = call(demo_workspace, "GET", "/api/export", format="ttl")
    assert turtle.content_type == "text/turtle"
    assert "@prefix" in turtle.body
    csv = call(demo_workspace, "GET", "/api/export", format="csv")
    assert "Activity" in csv.body["tables"]
    assert call(demo_workspace, "GET", "/api/export", format="xlsx").status == 422


def test_import_replaces_graph(workspace, demo_document):
    response = call(workspace, "POST", "/api/import", {"document": demo_document.to_dict()})
    assert response.status == 200
    assert response.body["nodes"] == len(demo_document.nodes)
    assert response.body["validation"]["valid"] is True


def test_import_accepts_turtle(workspace, demo_document, ontology):
    from setm.serialize.rdfmap import document_to_turtle

    response = call(workspace, "POST", "/api/import", {"turtle": document_to_turtle(demo_document, ontology)})
    assert response.body["nodes"] == len(demo_document.nodes)


def test_import_without_payload_is_rejected(workspace):
    assert call(workspace, "POST", "/api/import", {}).status == 422


def test_project_patch(workspace):
    response = call(workspace, "PATCH", "/api/project", {"name": "Skylark", "chief_engineer": "R. Mehta"})
    assert response.body["name"] == "Skylark"
    assert call(workspace, "GET", "/api/project").body["chief_engineer"] == "R. Mehta"


def test_save_and_reload_cycle(workspace):
    call(workspace, "POST", "/api/nodes", {"type": "Activity", "properties": {"name": "Persisted"}})
    saved = call(workspace, "POST", "/api/save", {"message": "test save"})
    assert saved.body["ok"] is True
    reloaded = call(workspace, "POST", "/api/reload", {})
    assert reloaded.body["graph"]["nodes"] == 1


def test_ontology_export(workspace):
    owl = call(workspace, "GET", "/api/ontology/export", format="owl")
    assert owl.content_type == "text/turtle"
    assert call(workspace, "GET", "/api/ontology/export", format="json").body["node_types"]
    assert call(workspace, "GET", "/api/ontology/export", format="pdf").status == 422


def test_token_guard():
    request = Request(method="GET", path="/api/health", headers={})
    assert require_token(request, "") is None
    assert require_token(request, "secret").status == 401
    allowed = Request(method="GET", path="/api/health", headers={"x-setm-token": "secret"})
    assert require_token(allowed, "secret") is None


def test_response_serialises_json():
    from setm.api.routes import Response

    assert json.loads(Response(body={"a": 1}).rendered()) == {"a": 1}


# -- element reports --------------------------------------------------------

def test_report_defaults_to_html(demo_workspace):
    response = call(demo_workspace, "GET", "/api/nodes/act.mtf/report")
    assert response.status == 200
    assert response.content_type.startswith("text/html")
    assert "<!DOCTYPE html>" in response.body
    assert "Traceability" in response.body


def test_report_markdown_and_json(demo_workspace):
    markdown = call(demo_workspace, "GET", "/api/nodes/act.mtf/report", format="md")
    assert markdown.content_type.startswith("text/markdown")
    assert markdown.body.startswith("# ")

    payload = call(demo_workspace, "GET", "/api/nodes/act.mtf/report", format="json")
    assert payload.content_type == "application/json"
    assert payload.body["element"]["id"] == "act.mtf"


def test_report_download_sets_a_filename(demo_workspace):
    inline = call(demo_workspace, "GET", "/api/nodes/act.mtf/report", format="md")
    assert "Content-Disposition" not in inline.headers

    download = call(demo_workspace, "GET", "/api/nodes/act.mtf/report", format="md", download="1")
    assert download.headers["Content-Disposition"].startswith("attachment; filename=")
    assert ".md" in download.headers["Content-Disposition"]


def test_report_rejects_an_unknown_format(demo_workspace):
    response = call(demo_workspace, "GET", "/api/nodes/act.mtf/report", format="docx")
    assert response.status == 422
    assert "Unsupported report format" in response.body["error"]["message"]


def test_report_for_a_missing_element_is_404(demo_workspace):
    assert call(demo_workspace, "GET", "/api/nodes/ghost/report").status == 404


def test_tool_usage_kpi_section(demo_workspace):
    response = call(demo_workspace, "GET", "/api/kpi", section="tool_usage")
    assert response.status == 200
    labels = {item["label"] for item in response.body["items"]}
    assert "Optical simulation tool" in labels


def test_allowed_edges_offers_tool_relations(demo_workspace):
    response = call(demo_workspace, "GET", "/api/edges/allowed", source_type="Activity")
    uses_tool = next(e for e in response.body["edge_types"] if e["name"] == "USES_TOOL")
    assert uses_tool["valid_targets"] == ["Tool"]
    assert uses_tool["question"] == "how"


def test_examples_lists_both_worked_examples(workspace):
    names = {item["name"] for item in call(workspace, "GET", "/api/examples").body["examples"]}
    assert names == {"payload", "modification"}


def test_loading_an_example_opens_it_as_a_new_project(workspace):
    from setm.modification_demo import build_modification_demo

    expected = build_modification_demo(workspace.ontology)
    before = workspace.settings.storage

    response = call(workspace, "POST", "/api/examples/load", {"name": "modification"})
    assert response.status == 200
    assert response.body["nodes"] == len(expected.nodes)
    assert response.body["edges"] == len(expected.edges)
    assert response.body["validation"]["valid"] is True

    health = call(workspace, "GET", "/api/health")
    assert health.body["graph"]["nodes"] == len(expected.nodes)
    # A project of its own: the one that was open is untouched, not overwritten.
    assert workspace.settings.storage != before
    assert workspace.settings.storage.endswith(".json")


def test_loading_an_unknown_example_is_rejected(workspace):
    response = call(workspace, "POST", "/api/examples/load", {"name": "nope"})
    assert response.status == 422


# -- undo, relation edits, gaps and coverage --------------------------------- #


def make(workspace, type_name, name):
    return call(workspace, "POST", "/api/nodes", {"type": type_name, "properties": {"name": name}}).body


def test_undo_and_redo_over_the_api(workspace):
    node = make(workspace, "Requirement", "Mass limit")
    gone = call(workspace, "DELETE", f"/api/nodes/{node['id']}").body
    undone = call(workspace, "POST", "/api/undo", {"change": gone["change"]})
    assert undone.status == 200
    assert undone.body["change"]["label"] == 'Delete Requirement "Mass limit"'
    assert call(workspace, "GET", f"/api/nodes/{node['id']}").status == 200
    assert call(workspace, "GET", "/api/health").body["history"]["redo"]["id"] == gone["change"]
    assert call(workspace, "POST", "/api/redo").status == 200
    assert call(workspace, "GET", f"/api/nodes/{node['id']}").status == 404
    # Autosave is on here: what was undone and redone is what is stored.
    assert node["id"] not in {n.id for n in workspace.backend.load().nodes}


def test_undo_of_a_change_that_is_no_longer_the_latest_is_409(workspace):
    first = make(workspace, "Requirement", "One")
    make(workspace, "Requirement", "Two")
    refused = call(workspace, "POST", "/api/undo", {"change": first["change"]})
    assert refused.status == 409
    assert "Two" in refused.body["error"]["message"]
    assert call(workspace, "POST", "/api/undo", {"change": "latest"}).status == 422


def test_retyping_and_editing_is_one_step(workspace):
    node = make(workspace, "Requirement", "Mass limit")
    revision = workspace.store.revision
    call(workspace, "PATCH", f"/api/nodes/{node['id']}", {"type": "Risk", "properties": {"name": "Too heavy"}})
    assert workspace.store.revision == revision + 1
    call(workspace, "POST", "/api/undo")
    restored = workspace.store.node(node["id"])
    assert (restored.type, restored.label) == ("Requirement", "Mass limit")


def test_a_refused_edit_does_not_leave_the_type_changed(workspace):
    node = make(workspace, "Requirement", "Mass limit")
    body = {"type": "Risk", "properties": {"name": None}}
    assert call(workspace, "PATCH", f"/api/nodes/{node['id']}", body).status == 422
    assert workspace.store.node(node["id"]).type == "Requirement"


def test_a_relation_can_be_pointed_elsewhere(workspace):
    ann, raj = make(workspace, "Person", "Ann"), make(workspace, "Person", "Raj")
    work = make(workspace, "Activity", "Weigh it")
    link = {"type": "RESPONSIBLE_FOR", "source": ann["id"], "target": work["id"]}
    edge = call(workspace, "POST", "/api/edges", link).body
    moved = call(workspace, "PATCH", f"/api/edges/{edge['id']}", {"source": raj["id"]})
    assert moved.status == 200
    assert (moved.body["id"], moved.body["source"]) == (edge["id"], raj["id"])
    wrong = call(workspace, "PATCH", f"/api/edges/{edge['id']}", {"type": "VERIFIES"})
    assert wrong.status == 422


def test_project_details_can_be_edited_and_undone(workspace):
    before = call(workspace, "GET", "/api/project").body["name"]
    edited = call(workspace, "PATCH", "/api/project", {"name": "Demonstrator", "phase": "B"})
    assert (edited.body["name"], edited.body["phase"]) == ("Demonstrator", "B")
    assert call(workspace, "PATCH", "/api/project", {"name": "  "}).status == 422
    call(workspace, "POST", "/api/undo")
    assert call(workspace, "GET", "/api/project").body["name"] == before


def test_history_does_not_survive_a_different_graph(demo_workspace):
    make(demo_workspace, "Risk", "Late")
    demo_workspace.save()
    call(demo_workspace, "POST", "/api/reload")
    assert call(demo_workspace, "POST", "/api/undo").status == 409


def test_coverage_and_gaps_over_the_api(demo_workspace):
    grid = call(demo_workspace, "GET", "/api/coverage", rows="Milestone", columns="Activity")
    assert grid.status == 200 and grid.body["cells"]
    assert call(demo_workspace, "GET", "/api/coverage", rows="Requirement", columns="Person").status == 422
    gaps = call(demo_workspace, "GET", "/api/gaps").body
    assert gaps["rules"] and all(demo_workspace.store.has_node(i) for i in gaps["gaps"])


def test_new_routes_need_an_open_project(ontology):
    from setm.config import Settings
    from setm.workspace import Workspace

    blank = Workspace.blank(Settings(ontology="aerospace-se-core"))
    for method, path in (("POST", "/api/undo"), ("POST", "/api/redo"), ("GET", "/api/coverage"), ("GET", "/api/gaps")):
        assert call(blank, method, path).status == 409


def test_an_element_can_be_created_already_linked(workspace):
    requirement = make(workspace, "Requirement", "Mass limit")
    body = {"type": "Activity", "properties": {"name": "Weigh it"}, "link": {"type": "VERIFIES", "target": requirement["id"]}}
    created = call(workspace, "POST", "/api/nodes", body)
    assert created.status == 201
    assert (created.body["link"]["source"], created.body["link"]["target"]) == (created.body["id"], requirement["id"])
    call(workspace, "POST", "/api/undo", {"change": created.body["change"]})
    assert (workspace.store.node_count, workspace.store.edge_count) == (1, 0)


def test_a_refused_link_leaves_no_stray_element(workspace):
    requirement = make(workspace, "Requirement", "Mass limit")
    for link in ({"type": "VERIFIES", "source": requirement["id"]}, {"type": "VERIFIES"}, {"target": requirement["id"]}, "x"):
        body = {"type": "Activity", "properties": {"name": "Weigh it"}, "link": link}
        assert call(workspace, "POST", "/api/nodes", body).status == 422
    assert workspace.store.node_count == 1


def test_a_new_element_can_take_over_a_link_that_allows_only_one(workspace):
    ann, work = make(workspace, "Person", "Ann"), make(workspace, "Activity", "Weigh it")
    edge = call(
        workspace, "POST", "/api/edges", {"type": "RESPONSIBLE_FOR", "source": ann["id"], "target": work["id"]}
    ).body
    link = {"type": "RESPONSIBLE_FOR", "target": work["id"]}
    body = {"type": "Person", "properties": {"name": "Raj"}, "link": link}
    assert call(workspace, "POST", "/api/nodes", body).status == 422
    link["replaces"] = edge["id"]
    raj = call(workspace, "POST", "/api/nodes", body).body
    assert (raj["link"]["id"], raj["link"]["source"]) == (edge["id"], raj["id"])
    call(workspace, "POST", "/api/undo")
    assert workspace.store.edge(edge["id"]).source == ann["id"]
    assert not workspace.store.has_node(raj["id"])

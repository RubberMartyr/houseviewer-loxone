"""Exercise the packaged LoxBerry PHP route with a live fixture gateway."""
import atexit
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

version = json.loads(Path("package.json").read_text())["version"]
root = Path(tempfile.mkdtemp(prefix="houseviewer-test-plugin-"))
atexit.register(shutil.rmtree, root, ignore_errors=True)
with ZipFile(Path("dist") / f"houseviewer-loxone-{version}.zip") as archive:
    archive.extractall(root)
house = json.loads((root / "bin/houseviewer-loxone/fixtures/house.json").read_text())
floor = house["levels"][-1]
house["levels"].append(dict(floor, id="attic", name="Attic", elevation=5.6,
                            height=3, roofSpaceRegionId="gable"))
house["roofSlabs"] = [dict(id="slab", baseLevelId=floor["id"], thickness=.2,
                           footprint=floor["footprint"], roofRegionId="gable", roofType="gable")]
points = [(0, 5.6, 0), (12, 5.6, 0), (12, 5.6, 10), (0, 5.6, 10), (0, 8.6, 5), (12, 8.6, 5)]
house["roofControlPoints"] = [
    dict(id=str(i), kind="eave" if i < 4 else "ridge", horizontalStatus="resolved",
         roofRegionId="gable", position=dict(x=x, y=y, z=z))
    for i, (x, y, z) in enumerate(points)
]
house["roofGraphEdges"] = [
    dict(id=f"{a}-{b}", startPointId=str(a), endPointId=str(b), kind=kind,
         status="resolved", roofRegionId="gable")
    for a, b, kind in [(0, 1, "eave"), (2, 3, "eave"), (4, 5, "ridge"),
                       (0, 4, "slope"), (4, 3, "slope"), (1, 5, "slope"), (5, 2, "slope")]
]
def request_json(url, payload=None, headers=None):
    body = json.dumps(payload).encode() if payload is not None else None
    request = Request(url, data=body, headers=headers or {}, method="POST" if body is not None else "GET")
    with urlopen(request, timeout=5) as response:
        return json.loads(response.read())


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


processes = []
errors = []


def stop_processes():
    for process in reversed(processes):
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)


atexit.register(stop_processes)
with tempfile.TemporaryDirectory(prefix="houseviewer-packaged-route-") as data_dir:
    for port in (5180, 5181):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                raise RuntimeError(f"Required packaged test port {port} is already in use.")
    env = os.environ.copy()
    env.update(DATA_DIR=data_dir, BRIDGE_MODE="miniserver", DEMO_AUTH="true",
               DEMO_PROJECT_ID="fixture-house", GATEWAY_PORT="5180", BRIDGE_PORT="5181")
    gateway_log = Path(data_dir) / "gateway.log"
    bridge_log = Path(data_dir) / "bridge.log"
    gateway_output = gateway_log.open("w")
    bridge_output = bridge_log.open("w")
    gateway = subprocess.Popen(
        ["node", str(root / "bin/houseviewer-loxone/apps/gateway/src/server.mjs")],
        cwd=root / "bin/houseviewer-loxone", env=env,
        stdout=gateway_output, stderr=subprocess.STDOUT,
    )
    processes.append(gateway)
    bridge = subprocess.Popen(
        ["node", str(root / "bin/houseviewer-loxone/apps/bridge/src/live-server.mjs")],
        cwd=root / "bin/houseviewer-loxone", env=env,
        stdout=bridge_output, stderr=subprocess.STDOUT,
    )
    processes.append(bridge)
    gateway_url = "http://127.0.0.1:5180"
    owner = {"content-type": "application/json", "x-demo-project": "fixture-house", "x-demo-role": "owner"}
    for _ in range(100):
        if gateway.poll() is not None or bridge.poll() is not None:
            gateway_output.flush()
            bridge_output.flush()
            raise RuntimeError(f"Packaged startup failed:\n{gateway_log.read_text()}\n{bridge_log.read_text()}")
        try:
            request_json(gateway_url + "/api/projects/fixture-house/snapshot", headers=owner)
            break
        except (URLError, TimeoutError):
            time.sleep(.1)
    else:
        raise RuntimeError("Packaged gateway did not become ready.")

    web = root / "webfrontend/htmlauth"
    php_port = available_port()
    php = shutil.which("php")
    if not php:
        raise RuntimeError("PHP is required to exercise the packaged plugin proxy.")
    php_server = subprocess.Popen(
        [php, "-S", f"127.0.0.1:{php_port}"], cwd=web,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    processes.append(php_server)
    base_url = f"http://127.0.0.1:{php_port}"
    for _ in range(100):
        if php_server.poll() is not None:
            raise RuntimeError("Packaged PHP entrypoint exited before startup.")
        try:
            with urlopen(base_url + "/index.php", timeout=2) as response:
                if response.status == 200:
                    break
        except (URLError, TimeoutError):
            time.sleep(.1)
    else:
        raise RuntimeError("Packaged PHP entrypoint did not become ready.")
    snap = request_json(gateway_url + "/api/projects/fixture-house/snapshot", headers=owner)
    upload_request = Request(
        base_url + "/proxy.php?path=/api/projects/fixture-house/house",
        data=json.dumps({"expectedVersion": snap["version"], "architecturalHouse": house}).encode(),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urlopen(upload_request, timeout=5) as response:
        assert response.status == 200

    pairing = request_json(gateway_url + "/api/pairings", {"projectId": "fixture-house"}, owner)
    paired = request_json(gateway_url + "/api/bridge/pair", {"code": pairing["code"]},
                          {"content-type": "application/json"})
    bridge_headers = {"content-type": "application/json", "authorization": "Bearer " + paired["token"]}
    action_uuid = "00000001-0000-0000-000000000001"
    controls = [
        {"id": "thermostat", "type": "IRoomControllerV2", "roomId": "kitchen", "actionUuid": action_uuid,
         "stateIds": {"tempActual": "actual", "tempTarget": "target", "comfortTemperature": "comfort",
                      "activeMode": "active-mode"},
         "capabilities": [], "actionIds": {}},
        {"id": "climate", "type": "ClimateController", "stateIds": {"controls": "climate-controls"},
         "capabilities": [], "actionIds": {}},
        {"id": "door", "name": "Front door", "type": "Intercom", "stateIds": {"bell": "bell"}, "capabilities": [], "actionIds": {}},
        {"id": "garden", "type": "Irrigation", "stateIds": {"currentZone": "zone", "zones": "zones"},
         "capabilities": [], "actionIds": {}},
        {"id": "security", "type": "Alarm", "stateIds": {"armed": "armed", "level": "alarm"},
         "capabilities": [], "actionIds": {}},
        {"id": "smoke", "type": "SmokeAlarm", "stateIds": {"level": "smoke-level", "alarmCause": "cause"},
         "capabilities": [], "actionIds": {}},
    ]
    controls.append({
        "id": "efm", "type": "EFM", "format": "%.3fkW", "capabilities": [], "actionIds": {},
        "energyFlow": {"nodes": [{"nodeType": "Group", "title": "Studio", "actualEfmState": "actual7"}],
                       "rest": True, "restName": "Remainder"},
        "stateIds": {"Gpwr": "grid", "Ppwr": "solar", "Spwr": "storage", "actual7": "load"},
    })
    loxone_rooms = [{"id": "kitchen", "name": "Keuken"}]
    inventory = {"schemaVersion": 1, "source": "loxone", "inventoryVersion": "packaged-route",
                 "rooms": loxone_rooms, "controls": controls}
    structure_controls = {
        "thermostat": {"type": "IRoomControllerV2", "room": "kitchen", "uuidAction": action_uuid,
                       "states": {"tempActual": "actual", "tempTarget": "target", "comfortTemperature": "comfort",
                                  "activeMode": "active-mode"}},
        "climate": {"type": "ClimateController", "states": {"controls": "climate-controls"}},
        "door": {"type": "Intercom", "states": {"bell": "bell"}},
        "garden": {"type": "Irrigation", "states": {"currentZone": "zone", "zones": "zones"}},
        "security": {"type": "Alarm", "states": {"armed": "armed", "level": "alarm"}},
        "smoke": {"type": "SmokeAlarm", "states": {"level": "smoke-level", "alarmCause": "cause"}},
    }

    def bridge_post(path, payload):
        return request_json(gateway_url + path, payload, bridge_headers)

    bridge_post("/api/bridge/inventory", {"inventory": inventory})
    bridge_post("/api/bridge/raw", {"structure": {"rooms": {"kitchen": {"name": "Keuken"}},
                                                   "controls": structure_controls}})
    bridge_post("/api/bridge/raw", {"events": [
        {"type": "value", "id": "actual", "value": 20.4},
        {"type": "value", "id": "target", "value": 18},
        {"type": "value", "id": "comfort", "value": 21.5},
        {"type": "value", "id": "active-mode", "value": 1},
        {"type": "text", "id": "climate-controls", "icon": "", "value": json.dumps([{"uuid": action_uuid, "demand": 1}])},
        {"type": "value", "id": "grid", "value": .889},
        {"type": "value", "id": "solar", "value": 0},
        {"type": "value", "id": "storage", "value": 0},
        {"type": "value", "id": "load", "value": .071},
        {"type": "value", "id": "bell", "value": 1},
        {"type": "value", "id": "zone", "value": 0},
        {"type": "text", "id": "zones", "icon": "", "value": '[{"id":0,"name":"Garden"}]'},
        {"type": "value", "id": "armed", "value": 1},
        {"type": "value", "id": "alarm", "value": 0},
        {"type": "value", "id": "smoke-level", "value": 2},
        {"type": "value", "id": "cause", "value": 3},
    ]})
    snap = request_json(gateway_url + "/api/projects/fixture-house/snapshot", headers=owner)
    request_json(gateway_url + "/api/projects/fixture-house/decisions",
                 {"expectedVersion": snap["version"],
                  "decision": {"loxoneRoomId": "kitchen", "kind": "link", "houseRoomIds": ["room-kitchen"],
                               "origin": "user", "updatedAt": "2026-12-16T00:00:00Z"}}, owner)
    mapping_url = base_url + "/proxy.php?path=/api/projects/fixture-house/mapping"
    mapping = request_json(mapping_url)
    assert any(room["id"] == "room-kitchen" for room in mapping["inventory"]["houseviewer"]["rooms"])
    assert any(control["id"] == "thermostat" for control in mapping["inventory"]["loxone"]["controls"])
    assert "thermostat" in mapping["telemetryOptions"]["climate:room-kitchen"]
    mapping["testPadding"] = "x" * 140000
    imported_mapping = request_json(mapping_url + "/import", mapping, {"content-type": "application/json"})
    assert imported_mapping["imported"]["decisions"] == 1
    assert not imported_mapping["imported"]["skipped"]
    live = request_json(gateway_url + "/api/projects/fixture-house/telemetry", headers=owner)
    kitchen = next(room for room in live["rooms"] if room["roomId"] == "room-kitchen")
    assert kitchen["temperatureC"] == 20.4 and kitchen["heating"]["targetC"] == 18, kitchen
    assert kitchen["heating"]["operation"] == "heating", kitchen
    bridge_post("/api/bridge/heartbeat", {})

    heartbeat_stop = threading.Event()
    def send_heartbeat():
        while not heartbeat_stop.wait(1):
            try:
                bridge_post("/api/bridge/heartbeat", {})
            except URLError as error:
                errors.append(str(error))
                return

    heartbeat_thread = threading.Thread(target=send_heartbeat, daemon=True)
    heartbeat_thread.start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader", "--use-angle=swiftshader"])
            page = browser.new_page(viewport={"width": 1250, "height": 900})
            page.on("pageerror", lambda error: errors.append(error.stack or str(error)))
            page.goto(base_url + "/index.php")
            page.locator(".viewer-page canvas").first.wait_for(timeout=20000)
            page.get_by_text("Er wordt aangebeld").wait_for(timeout=20000)
            page.get_by_text("Brand- en wateralarm").wait_for(timeout=20000)
            assert page.get_by_text("Garden").count() > 0
            flow = page.locator(".hv-flow")
            flow.get_by_text("71 W", exact=True).wait_for(timeout=20000)
            assert flow.get_by_text("Studio", exact=True).is_visible()
            assert flow.get_by_text("818 W", exact=True).is_visible()
            assert flow.get_by_text("Remainder", exact=True).is_visible()
            page.get_by_role("button", name="Weergave").click(force=True)
            page.get_by_role("button", name="Woning verkennen").click()
            page.get_by_role("button", name="Gelijkvloers", exact=True).click()
            page.get_by_role("button", name="Keuken", exact=True).click()
            page.keyboard.press("Escape")
            page.get_by_role("button", name="Aanzicht").wait_for(state="visible")
            page.get_by_role("button", name="Aanzicht").click(force=True)
            page.get_by_role("button", name="Temperatuur + licht").click()
            page.get_by_text("20,4 °C").first.wait_for(timeout=20000)
            canvas = page.locator(".viewer-page canvas").first.element_handle()
            page.get_by_role("button", name="Verwarming").click()
            page.get_by_text("Verwarming").last.wait_for(timeout=10000)
            bridge_post("/api/bridge/raw", {"events": [{"type": "value", "id": "target", "value": 19}]})
            page.get_by_text("19,0 °C").first.wait_for(timeout=20000)
            viewer_text = page.locator(".viewer-page").inner_text()
            assert "Keuken" in viewer_text and "← Gelijkvloers" in viewer_text, viewer_text
            assert "Verwarmen" in viewer_text, viewer_text
            assert all(label in viewer_text for label in (
                "Intercom", "Er wordt aangebeld", "Bewatering", "Garden", "Inbraakalarm",
                "Ingeschakeld", "Brand en water", "Brand- en wateralarm",
            )), viewer_text
            assert canvas.evaluate("(node) => node === document.querySelector('.viewer-page canvas')"), "viewer canvas remounted after a live update"
            assert not errors, errors
            page.locator(".viewer-page").screenshot(path="dist/gable.png", timeout=15000)
            page.get_by_role("button", name="Connector", exact=True).click()
            page.get_by_role("heading", name="Telemetry sources").wait_for()
            original = {key: mapping[key] for key in ("format", "version", "decisions")}
            original["telemetrySources"] = {"intercom": "door"}
            upload_file = Path(data_dir) / "mapping-v1.json"
            upload_file.write_text(json.dumps(original))
            page.locator('input[accept="application/json,.json"]').set_input_files(str(upload_file))
            page.get_by_text("Imported 1 confirmed decisions").wait_for(timeout=10000)
            section = page.locator(".telemetry-overview")
            intercom_row = section.locator(".source-row", has_text="Intercom").first
            assert "Front door" in intercom_row.inner_text() and "explicit" in intercom_row.inner_text()
            intercom_row.get_by_role("button", name="Change").click()
            page.get_by_role("button", name="Automatic / no explicit choice").click()
            page.wait_for_function("""() => [...document.querySelectorAll('.source-row')]
              .some(row => row.textContent.includes('Intercom') && row.textContent.includes('automatic'))""")
            page.reload()
            page.get_by_role("button", name="Connector", exact=True).click()
            page.get_by_role("heading", name="Telemetry sources").wait_for()
            assert "automatic" in page.locator(".source-row", has_text="Intercom").first.inner_text()
            with page.expect_download() as downloaded:
                page.get_by_role("button", name="Export mapping (JSON)").click()
            exported = json.loads(downloaded.value.path().read_text())
            assert "intercom" not in exported["telemetrySources"]
            assert exported["resolvedAutomaticSources"]["intercom"] == ["door"]
            page.locator('input[accept="application/json,.json"]').set_input_files(str(downloaded.value.path()))
            page.get_by_text("Imported 1 confirmed decisions").wait_for(timeout=10000)
            assert "automatic" in page.locator(".source-row", has_text="Intercom").first.inner_text()
            section.screenshot(path="dist/telemetry-desktop.png")
            page.set_viewport_size({"width": 390, "height": 844})
            section.screenshot(path="dist/telemetry-mobile.png")
            browser.close()
    finally:
        heartbeat_stop.set()
        heartbeat_thread.join(timeout=3)
        stop_processes()
    assert not errors, errors

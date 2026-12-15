"""Smoke test the shipped plugin, with isolated gateway responses and a fitted attic."""
import json
from pathlib import Path
from urllib.parse import urlparse
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

root = Path("dist/test-plugin")
with ZipFile(next(Path("dist").glob("houseviewer-loxone-*.zip"))) as archive:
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
snapshot = dict(projectId="test", version=1, mode="demo", bridge="offline", states={},
                commands=[], controlsByRoom={}, house=dict(revisionId="fixture", rooms=[
                    dict(id=r["id"], label=r["name"]) for r in house["rooms"]]),
                loxone=dict(rooms=[], controls=[]), matching=dict(review=[], confirmed=[], automatic=[]))


def serve(route):
    path = urlparse(route.request.url).path
    headers = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*"}
    if route.request.method == "OPTIONS":
        return route.fulfill(status=204, headers=headers)
    if path.endswith("/snapshot"):
        return route.fulfill(json=snapshot, headers=headers)
    if path.endswith("/house"):
        return route.fulfill(json={"architecturalHouse": house}, headers=headers)
    web = root / "webfrontend/htmlauth"
    file = web / (path.lstrip("/") or "index.html")
    if file.resolve().is_relative_to(web.resolve()) and file.is_file():
        return route.fulfill(path=file)
    route.abort()


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader", "--use-angle=swiftshader"])
    page = browser.new_page(viewport={"width": 1250, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(error.stack or str(error)))
    page.route("**/*", serve)
    page.goto("http://localhost/")
    try:
        page.locator(".viewer-frame canvas").first.wait_for(timeout=20000)
        page.wait_for_timeout(3500)
        assert not errors, errors
        page.locator(".viewer-frame").screenshot(path="dist/gable.png", timeout=15000)
    finally:
        print("Browser errors", errors)
        browser.close()
    assert not errors, errors

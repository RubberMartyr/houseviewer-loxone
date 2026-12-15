import { useCallback, useEffect, useMemo, useState } from "react";
import { HouseViewer, type HouseviewerJson } from "@ive/houseviewer";
import type { HouseInventory, LoxoneControl, MappingDecision } from "@houseviewer/contracts";

const DEMO_PROJECT_ID = "fixture-house";
const GATEWAY = "";
const BRIDGE = "/bridge";

type Link = {
  loxoneRoomId: string;
  houseRoomIds: string[];
  confidence: "confirmed" | "automatic";
  reason: string;
};
type Candidate = { houseRoomId: string; score: number; reason: string };
type ReviewItem = { loxoneRoomId: string; reason: string; candidates: Candidate[] };
type Snapshot = {
  projectId: string;
  house: HouseInventory;
  loxone: {
    rooms: Array<{ id: string; name?: string; floorLabel?: string }>;
    controls: LoxoneControl[];
  };
  matching: {
    confirmed: Link[];
    automatic: Link[];
    review: ReviewItem[];
    unmatchedHouseRooms: string[];
    unmatchedLoxoneRooms: string[];
  };
  decisions: MappingDecision[];
  version: number;
  bridge: "connected" | "stale" | "disconnected";
  mode?: "simulator" | "miniserver";
  states: Record<string, { value: boolean | number; updatedAt: string }>;
  commands: Array<{ requestId: string; status: string; controlId: string }>;
  controlsByRoom: Record<string, LoxoneControl[]>;
};

export type SetupProps = {
  projectId?: string;
  gatewayUrl?: string;
  bridgeUrl?: string;
  requestHeaders?: HeadersInit;
};

export function App({
  projectId = DEMO_PROJECT_ID,
  gatewayUrl = GATEWAY,
  bridgeUrl = BRIDGE,
  requestHeaders,
}: SetupProps = {}) {
  const roleHeaders = useMemo(() => {
    const headers = new Headers(requestHeaders ?? {});
    if (!requestHeaders) {
      headers.set("x-demo-project", projectId);
      headers.set("x-demo-role", "owner");
    }
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return Object.fromEntries(headers.entries());
  }, [projectId, requestHeaders]);
  const apiBase = gatewayUrl.replace(/\/$/u, "");
  const apiProjectId = encodeURIComponent(projectId);
  const bridgeBase = bridgeUrl.replace(/\/$/u, "");
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [pairingCode, setPairingCode] = useState("");
  const [pairingExpiry, setPairingExpiry] = useState("");
  const [setupState, setSetupState] = useState("waiting");
  const [message, setMessage] = useState("");
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [search, setSearch] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [editingId, setEditingId] = useState("");
  const [saving, setSaving] = useState(false);
  const [architecturalHouse, setArchitecturalHouse] = useState<HouseviewerJson>();
  const [uploadingHouse, setUploadingHouse] = useState(false);
  const [houseStatus, setHouseStatus] = useState("");
  const [miniserverNumber, setMiniserverNumber] = useState("1");
  const [miniserverSerial, setMiniserverSerial] = useState("");
  const [bridgeStatus, setBridgeStatus] = useState("");

  const refresh = useCallback(async () => {
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/snapshot`, { headers: roleHeaders });
    if (!response.ok) throw new Error(`Could not read the project inventory (${response.status}).`);
    const next = await response.json() as Snapshot;
    setSnapshot(next);
    if (next.mode === "miniserver") {
      const bridgeResponse = await fetch(`${bridgeBase}/health`);
      if (!bridgeResponse.ok) throw new Error("Could not read the Miniserver bridge status.");
      const bridge = await bridgeResponse.json() as { status?: string };
      setBridgeStatus(bridge.status ?? "Bridge status unavailable.");
    }
    setSetupState(next.bridge === "connected" ? "connected" : next.bridge === "stale" ? "disconnected" : "waiting");
    setMessage("");
  }, [apiBase, apiProjectId, roleHeaders, bridgeBase]);

  const refreshArchitecturalHouse = useCallback(async () => {
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/house`, { headers: roleHeaders });
    if (!response.ok) throw new Error(`Could not read the ArchitecturalHouse JSON (${response.status}).`);
    const data = await response.json() as { architecturalHouse: HouseviewerJson };
    setArchitecturalHouse(data.architecturalHouse);
  }, [apiBase, apiProjectId, roleHeaders]);

  useEffect(() => {
    void refresh().catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Gateway is unavailable."));
    void refreshArchitecturalHouse().catch((error: unknown) => setMessage(error instanceof Error ? error.message : "HouseViewer model is unavailable."));
    const timer = window.setInterval(() => {
      void refresh().catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [refresh, refreshArchitecturalHouse]);

  const houseById = useMemo(
    () => new Map(snapshot?.house.rooms.map((room) => [room.id, room]) ?? []),
    [snapshot],
  );
  const loxoneById = useMemo(
    () => new Map(snapshot?.loxone.rooms.map((room) => [room.id, room]) ?? []),
    [snapshot],
  );
  const links = useMemo(
    () => [...(snapshot?.matching.confirmed ?? []), ...(snapshot?.matching.automatic ?? [])],
    [snapshot],
  );
  const linkedRooms = useMemo(() => {
    const rooms = new Map<string, Array<{ loxoneRoomId: string; confidence: string }>>();
    for (const link of links) {
      for (const roomId of link.houseRoomIds) {
        const current = rooms.get(roomId) ?? [];
        current.push({ loxoneRoomId: link.loxoneRoomId, confidence: link.confidence });
        rooms.set(roomId, current);
      }
    }
    return rooms;
  }, [links]);
  const unassignedControls = snapshot?.loxone.controls.filter(
    (control) => !control.roomId || !loxoneById.has(control.roomId),
  ) ?? [];

  async function connect() {
    setSetupState("waiting");
    setMessage("");
    const response = await fetch(`${apiBase}/api/pairings`, {
      method: "POST",
      headers: roleHeaders,
      body: JSON.stringify({ projectId }),
    });
    const data = await response.json() as { code?: string; expiresAt?: string; error?: string };
    if (!response.ok || !data.code) throw new Error(data.error ?? "Pairing code could not be created.");
    setPairingCode(data.code);
    setPairingExpiry(data.expiresAt ?? "");
    setSetupState("waiting");
  }

  async function pairSimulator() {
    if (!pairingCode) return;
    setSetupState("reading");
    setMessage("");
    const response = await fetch(`${bridgeBase}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairingCode, number: miniserverNumber, serial: miniserverSerial }),
    });
    const data = await response.json() as { error?: string };
    if (!response.ok) {
      setSetupState("waiting");
      throw new Error(data.error ?? "Bridge pairing failed.");
    }
    setPairingCode("");
    await refresh();
    if (snapshot?.mode !== "miniserver") setSetupState("connected");
  }

  async function saveDecision(
    loxoneRoomId: string,
    kind: MappingDecision["kind"],
    houseRoomIds: string[] = [],
  ) {
    if (!snapshot) return;
    setSaving(true);
    setMessage("");
    try {
      const decision: MappingDecision = {
        loxoneRoomId,
        kind,
        houseRoomIds,
        origin: "user",
        updatedAt: new Date().toISOString(),
      };
      const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/decisions`, {
        method: "POST",
        headers: roleHeaders,
        body: JSON.stringify({ expectedVersion: snapshot.version, decision }),
      });
      const data = await response.json() as Snapshot & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Could not save this decision.");
      setSnapshot(data);
      setEditingId("");
      setDrafts((existing) => {
        const updated = { ...existing };
        delete updated[loxoneRoomId];
        return updated;
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save this decision.");
      await refresh();
    } finally {
      setSaving(false);
    }
  }

  async function undo(loxoneRoomId: string) {
    if (!snapshot) return;
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/decisions/${encodeURIComponent(loxoneRoomId)}`, {
      method: "DELETE",
      headers: roleHeaders,
      body: JSON.stringify({ expectedVersion: snapshot.version }),
    });
    const data = await response.json() as Snapshot & { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Could not undo this mapping.");
    setSnapshot(data);
  }

  async function changeRevision(revision: "current" | "changed") {
    if (!snapshot) return;
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/house/revision`, {
      method: "POST",
      headers: roleHeaders,
      body: JSON.stringify({ revision, expectedVersion: snapshot.version }),
    });
    const data = await response.json() as Snapshot & { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Could not load the fixture revision.");
    setSnapshot(data);
    await refreshArchitecturalHouse();
    setSelectedRoomId("");
  }

  async function replaceHouse(file: File) {
    if (!snapshot) throw new Error("Wait for the project inventory before updating the house.");
    if (file.size > 7_500_000) throw new Error("House JSON must be no larger than 7.5 MB.");
    setUploadingHouse(true);
    setHouseStatus("Validating and saving the house JSON…");
    setMessage("");
    try {
      let model: HouseviewerJson;
      try {
        model = JSON.parse(await file.text()) as HouseviewerJson;
      } catch {
        throw new Error("The selected file is not valid JSON.");
      }
      const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/house`, {
        method: "POST",
        headers: roleHeaders,
        body: JSON.stringify({ expectedVersion: snapshot.version, architecturalHouse: model }),
      });
      const data = await response.json() as Snapshot & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "House JSON could not be updated.");
      setSnapshot(data);
      setArchitecturalHouse(model);
      setSelectedRoomId("");
      setHouseStatus("House updated. The previous JSON is saved as a backup.");
    } catch (error) {
      setHouseStatus(error instanceof Error ? error.message : "House JSON could not be updated.");
      throw error;
    } finally {
      setUploadingHouse(false);
    }
  }

  async function operate(control: LoxoneControl) {
    if (!snapshot || snapshot.bridge !== "connected") return;
    const current = snapshot.states[control.id]?.value === true;
    const requestId = crypto.randomUUID();
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/commands`, {
      method: "POST",
      headers: roleHeaders,
      body: JSON.stringify({
        requestId,
        controlId: control.id,
        desiredState: !current,
        expiresAt: new Date(Date.now() + 7000).toISOString(),
      }),
    });
    const data = await response.json() as { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Command was not accepted.");
    setMessage(`Command pending (${requestId.slice(0, 8)}…).`);
  }

  async function simulateSwitch(control: LoxoneControl) {
    const response = await fetch(`${bridgeBase}/simulate-switch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ controlId: control.id }),
    });
    const data = await response.json() as { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Simulator state update failed.");
    await refresh();
  }

  async function revoke() {
    if (!snapshot) return;
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/installations/revoke`, {
      method: "POST",
      headers: roleHeaders,
      body: "{}",
    });
    if (!response.ok) throw new Error("Bridge revocation failed.");
    await refresh();
  }

  async function downloadMiniserverData() {
    const response = await fetch(`${apiBase}/api/projects/${apiProjectId}/miniserver-data`, { headers: roleHeaders });
    if (!response.ok) throw new Error("Could not read the Miniserver data.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "miniserver-data.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  function safeRun(action: () => Promise<void>) {
    void action().catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Action failed."));
  }

  if (!snapshot) {
    return (
      <main className="shell">
        <header className="brand"><span className="brand-mark">H</span><span>HouseViewer <i>×</i> Loxone</span></header>
        <div className="loading card">{message || "Reading local demo inventory…"}</div>
      </main>
    );
  }

  const selectedLinks = linkedRooms.get(selectedRoomId) ?? [];
  const selectedControls = selectedLinks.flatMap(({ loxoneRoomId }) => snapshot.controlsByRoom[loxoneRoomId] ?? []);
  const questionCount = snapshot.matching.review.length;

  return (
    <main className="shell">
      <header className="brand">
        <span className="brand-mark">H</span>
        <span>HouseViewer <i>×</i> Loxone</span>
        <span className={`connection ${snapshot.bridge}`}>{snapshot.bridge === "connected" ? "Bridge connected" : snapshot.bridge === "stale" ? "Connection stale" : "Bridge disconnected"}</span>
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">HOME INTEGRATION · FIRST SETUP</p>
          <h1>Your rooms, connected.</h1>
          <p className="subhead">{snapshot.mode === "miniserver" ? "Read rooms and states from the Miniserver configured in LoxBerry." : "Pair a local bridge. Room names are matched automatically; only meaningful gaps need your input."}</p>
        </div>
        <div className="connect-card card">
          <div className="connect-step"><span className={`step-dot ${setupState === "connected" ? "done" : ""}`}>1</span><span>Connect bridge</span><span className="muted">{setupState === "connected" ? "Connected" : "Waiting"}</span></div>
          <div className="connect-step"><span className={`step-dot ${snapshot.loxone.rooms.length ? "done" : ""}`}>2</span><span>Read inventories</span><span className="muted">{snapshot.loxone.rooms.length ? "Ready" : "Not paired"}</span></div>
          <div className="connect-step"><span className={`step-dot ${questionCount === 0 ? "done" : ""}`}>3</span><span>Review matches</span><span className="muted">{questionCount ? `${questionCount} questions` : "Ready"}</span></div>
          {!pairingCode ? (
            <button className="primary full" onClick={() => safeRun(connect)} disabled={setupState === "reading"}>
              {snapshot.bridge === "connected" ? "Create new pairing code" : "Connect Loxone"}
            </button>
          ) : (
            <div className="pairing">
              <span className="muted">Short-lived pairing code · expires {pairingExpiry ? new Date(pairingExpiry).toLocaleTimeString() : "soon"}</span>
              <strong className="pair-code">{pairingCode}</strong>
              {snapshot.mode === "miniserver" && <>
                <label>Miniserver number in LoxBerry
                  <input value={miniserverNumber} onChange={(event) => setMiniserverNumber(event.target.value)} inputMode="numeric" />
                </label>
                <label>Miniserver serial number (12 hexadecimal characters)
                  <input value={miniserverSerial} onChange={(event) => setMiniserverSerial(event.target.value)} autoComplete="off" />
                </label>
              </>}
              <button className="primary full" onClick={() => safeRun(pairSimulator)}>{snapshot.mode === "miniserver" ? "Connect configured Miniserver" : "Pair simulated bridge"}</button>
            </div>
          )}
          {setupState === "reading" && <p className="status-note">Reading both inventories…</p>}
          {snapshot.mode === "miniserver" && <p className="status-note">{bridgeStatus} Gen 1 transmits status data without TLS; use a trusted local network.</p>}
        </div>
      </section>

      {message && <div role="alert" className="notice">{message}</div>}

      <section className="viewer-section card">
        <div className="section-title">
          <div><p className="eyebrow">HOUSEVIEWER</p><h2>House model</h2></div>
          <label className="secondary house-upload">
            {uploadingHouse ? "Validating…" : "Upload house JSON"}
            <input
              type="file"
              accept=".json,application/json"
              disabled={uploadingHouse}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) safeRun(() => replaceHouse(file));
              }}
            />
          </label>
        </div>
        {houseStatus && <p className="house-status" role="status">{houseStatus}</p>}
        {snapshot.house.rooms.length === 0 && (
          <p className="house-status">This model contains no rooms. Room matching will be available when a model with rooms is uploaded.</p>
        )}
        <div className="viewer-frame">
          {architecturalHouse
            ? <HouseViewer model={architecturalHouse} />
            : <p className="muted empty">Loading the saved ArchitecturalHouse model…</p>}
        </div>
      </section>

      <section className="summary-grid">
        <article className="card inventory-card">
          <div className="section-title"><div><p className="eyebrow">HOUSEVIEWER</p><h2>Architectural rooms</h2></div><span className="count">{snapshot.house.rooms.length}</span></div>
          <p className="muted small">Project <code>{snapshot.projectId}</code> · {snapshot.house.revisionId}</p>
          <div className="room-list">
            {snapshot.house.rooms.map((room) => (
              <button key={room.id} className={`room-row ${selectedRoomId === room.id ? "selected" : ""}`} onClick={() => setSelectedRoomId(room.id)}>
                <span><strong>{room.label ?? "Unnamed room"}</strong><small>{room.floorLabel ?? "Floor unknown"}{room.identityIsDurable ? "" : " · identity needs review"}</small></span>
                <span className="match-mark">{linkedRooms.has(room.id) ? `${linkedRooms.get(room.id)!.length} link${linkedRooms.get(room.id)!.length === 1 ? "" : "s"}` : "Unlinked"}</span>
              </button>
            ))}
          </div>
        </article>
        <article className="card inventory-card">
          <div className="section-title"><div><p className="eyebrow">LOXONE MINISERVER</p><h2>Rooms & controls</h2></div><span className="count">{snapshot.loxone.rooms.length}</span></div>
          <p className="muted small">Controls follow the room assignment in Loxone.</p>
          <div className="room-list">
            {snapshot.loxone.rooms.map((room) => {
              const controls = snapshot.controlsByRoom[room.id] ?? [];
              const link = links.find((item) => item.loxoneRoomId === room.id);
              return (
                <div key={room.id} className="loxone-row">
                  <span><strong>{room.name ?? "Unnamed Loxone room"}</strong><small>{controls.length} assigned control{controls.length === 1 ? "" : "s"} · {link ? link.confidence : "Needs review"}</small></span>
                  <span className="control-preview">{controls.slice(0, 2).map((control) => control.name ?? "Unnamed").join(", ")}</span>
                </div>
              );
            })}
            {snapshot.loxone.rooms.length === 0 && <p className="muted empty">Pair the bridge to read its rooms and controls.</p>}
            {unassignedControls.length > 0 && (
              <details className="unassigned">
                <summary>Unassigned controls ({unassignedControls.length})</summary>
                {unassignedControls.map((control) => <p key={control.id}>{control.name ?? "Unnamed"} <small>{control.type ?? "Unknown type"}</small></p>)}
              </details>
            )}
          </div>
        </article>
      </section>

      <section className="matches card">
        <div className="section-title"><div><p className="eyebrow">RECONCILIATION</p><h2>Review room matches</h2></div><span className="count">{questionCount} to review</span></div>
        <div className="automatic">
          <div className="automatic-heading"><span className="check-icon">✓</span><strong>{snapshot.matching.automatic.length} confident automatic matches</strong></div>
          {snapshot.matching.automatic.map((link) => (
            <div className="match-row" key={link.loxoneRoomId}>
              <span>{loxoneById.get(link.loxoneRoomId)?.name}</span><b>→</b>
              <span>{link.houseRoomIds.map((id) => houseById.get(id)?.label ?? "Unnamed room").join(" + ")}</span>
              <small>{link.reason}</small>
              <button className="text-button" onClick={() => {
                setDrafts((old) => ({ ...old, [link.loxoneRoomId]: [...link.houseRoomIds] }));
                setEditingId((current) => current === link.loxoneRoomId ? "" : link.loxoneRoomId);
              }}>{editingId === link.loxoneRoomId ? "Close" : "Correct"}</button>
              {editingId === link.loxoneRoomId && (
                <div className="auto-editor">
                  <p className="muted small">Change this match or select multiple rooms for a shared zone.</p>
                  {snapshot.house.rooms.map((houseRoom) => {
                    const selected = drafts[link.loxoneRoomId] ?? [];
                    return (
                      <label key={houseRoom.id}>
                        <input
                          type="checkbox"
                          checked={selected.includes(houseRoom.id)}
                          onChange={(event) => setDrafts((old) => ({
                            ...old,
                            [link.loxoneRoomId]: event.target.checked
                              ? [...selected, houseRoom.id]
                              : selected.filter((id) => id !== houseRoom.id),
                          }))}
                        />
                        {houseRoom.label ?? "Unnamed room"} · {houseRoom.floorLabel ?? "Floor unknown"}
                      </label>
                    );
                  })}
                  <button className="primary" disabled={!drafts[link.loxoneRoomId]?.length || saving} onClick={() => safeRun(() => saveDecision(link.loxoneRoomId, "link", drafts[link.loxoneRoomId] ?? []))}>Save correction</button>
                </div>
              )}
            </div>
          ))}
          {snapshot.matching.confirmed.map((link) => (
            <div className="match-row confirmed" key={link.loxoneRoomId}>
              <span>{loxoneById.get(link.loxoneRoomId)?.name}</span><b>→</b>
              <span>{link.houseRoomIds.map((id) => houseById.get(id)?.label ?? "Unnamed room").join(" + ")}</span>
              <small>Confirmed · {link.reason}</small>
              <button className="text-button" onClick={() => safeRun(() => undo(link.loxoneRoomId))}>Undo</button>
            </div>
          ))}
          {!snapshot.matching.automatic.length && !snapshot.matching.confirmed.length && <p className="muted small">No room links yet.</p>}
        </div>

        <div className="questions">
          {snapshot.matching.review.map((item) => {
            const room = loxoneById.get(item.loxoneRoomId);
            const controls = snapshot.controlsByRoom[item.loxoneRoomId] ?? [];
            const selected = drafts[item.loxoneRoomId] ?? [];
            const filteredRooms = snapshot.house.rooms.filter((houseRoom) =>
              `${houseRoom.label ?? ""} ${houseRoom.floorLabel ?? ""}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
            );
            return (
              <article className="question" key={item.loxoneRoomId}>
                <div className="question-intro">
                  <span className="question-mark">?</span>
                  <div><p className="eyebrow">LOXONE ROOM</p><h3>{room?.name ?? "Unnamed room"}</h3><p className="question-controls">{controls.length ? controls.map((control) => control.name ?? control.type ?? "Unknown control").join(" · ") : "No assigned controls"}</p><p className="muted small">{item.reason}</p></div>
                </div>
                {item.candidates.length > 0 && <p className="candidate-hint">Suggested: {item.candidates.map((candidate) => {
                  const target = houseById.get(candidate.houseRoomId);
                  return `${target?.label ?? "Unnamed"} (${target?.floorLabel ?? "floor unknown"})`;
                }).join(" · ")}</p>}
                <label className="search-label">Choose one room, or select several for a shared Loxone zone
                  <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search rooms and floors…" />
                </label>
                <div className="candidate-list">
                  {filteredRooms.map((houseRoom) => (
                    <label className="candidate" key={houseRoom.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(houseRoom.id)}
                        onChange={(event) => setDrafts((old) => ({
                          ...old,
                          [item.loxoneRoomId]: event.target.checked
                            ? [...selected, houseRoom.id]
                            : selected.filter((id) => id !== houseRoom.id),
                        }))}
                      />
                      <span><strong>{houseRoom.label ?? "Unnamed room"}</strong><small>{houseRoom.floorLabel ?? "Floor unknown"}{houseRoom.identityIsDurable ? "" : " · review after revision"}</small></span>
                      {item.candidates.some((candidate) => candidate.houseRoomId === houseRoom.id) && <em>Suggested</em>}
                    </label>
                  ))}
                </div>
                <div className="question-actions">
                  <button className="primary" disabled={!selected.length || saving} onClick={() => safeRun(() => saveDecision(item.loxoneRoomId, "link", selected))}>
                    {selected.length > 1 ? "Confirm shared zone" : "Confirm room"}
                  </button>
                  <button className="secondary" disabled={saving} onClick={() => safeRun(() => saveDecision(item.loxoneRoomId, "leave-unlinked"))}>Leave unlinked</button>
                  <button className="text-button" disabled={saving} onClick={() => safeRun(() => saveDecision(item.loxoneRoomId, "exclude"))}>Exclude</button>
                </div>
              </article>
            );
          })}
          {questionCount === 0 && <div className="complete"><span>✓</span><strong>All room questions are resolved.</strong><p>Unmatched rooms can remain unlinked.</p></div>}
        </div>
      </section>

      <section className="controls card">
        <div className="section-title"><div><p className="eyebrow">ROOM CONTROLS</p><h2>{selectedRoomId ? houseById.get(selectedRoomId)?.label ?? "Unnamed room" : "Select a linked room"}</h2></div>{selectedRoomId && <span className="count">{selectedControls.length} controls</span>}</div>
        {selectedRoomId && <p className="muted small">{houseById.get(selectedRoomId)?.floorLabel ?? "Floor unknown"} · One room selection opens all controls assigned to its linked Loxone room{selectedLinks.length > 1 ? "s" : ""}.</p>}
        {!selectedRoomId && <p className="muted empty">Choose a room from the HouseViewer inventory above.</p>}
        {selectedRoomId && selectedControls.length === 0 && <p className="muted empty">This room has no assigned Loxone controls.</p>}
        <div className="control-grid">
          {selectedControls.map((control) => {
            const state = snapshot.states[control.id];
            const isSwitch = control.capabilities.includes("switch");
            const command = [...snapshot.commands].reverse().find((item) => item.controlId === control.id);
            const stateFresh = state && snapshot.bridge === "connected" &&
              (snapshot.mode === "miniserver" || Date.now() - Date.parse(state.updatedAt) < 5000);
            return (
              <article className="control-card" key={`${control.id}-${selectedRoomId}`}>
                <div className="control-icon">{isSwitch ? "◉" : "°"}</div>
                <div className="control-details"><strong>{control.name ?? "Unnamed control"}</strong><small>{control.type ?? "Unknown type"} · {control.roomId ? "Assigned to room" : "Unassigned"}</small></div>
                <div className={`state-pill ${stateFresh ? "fresh" : "stale"}`}>{state ? (isSwitch ? state.value ? "On" : "Off" : snapshot.mode === "miniserver" ? String(state.value) : `${state.value} °C`) : "No state"}{!stateFresh && state ? " · stale" : ""}</div>
                {isSwitch && snapshot.mode !== "miniserver" && <button className="secondary compact" disabled={!stateFresh} onClick={() => safeRun(() => operate(control))}>Set {state?.value === true ? "off" : "on"}</button>}
                {isSwitch && snapshot.mode !== "miniserver" && <button className="text-button compact" disabled={snapshot.bridge !== "connected"} onClick={() => safeRun(() => simulateSwitch(control))}>Simulator wall switch</button>}
                {command && <small className="command-status">Last command: {command.status}</small>}
                {state && <small className="updated">Updated {new Date(state.updatedAt).toLocaleTimeString()}</small>}
              </article>
            );
          })}
        </div>
      </section>

      <footer>
        <span>HouseViewer model · {snapshot.mode === "miniserver" ? "read-only Miniserver bridge" : "simulated Loxone bridge"}</span>
        <div className="footer-actions">
          {snapshot.mode === "miniserver" && <button className="text-button" onClick={() => safeRun(downloadMiniserverData)}>Download Miniserver data</button>}
          {snapshot.house.revisionId.startsWith("fixture-revision-") && (
            <button className="text-button" onClick={() => safeRun(() => changeRevision(snapshot.house.revisionId.endsWith("2") ? "current" : "changed"))}>
              Load {snapshot.house.revisionId.endsWith("2") ? "original" : "changed"} house revision
            </button>
          )}
          <button className="text-button danger" disabled={snapshot.bridge === "disconnected"} onClick={() => safeRun(revoke)}>Revoke bridge pairing</button>
        </div>
      </footer>
    </main>
  );
}

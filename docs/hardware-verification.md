# Gen 1 hardware verification checklist

**Status: not performed.** No physical Miniserver Gen 1 was available, and the
official Loxone API page could not be retrieved in this environment. The
included protocol fixture is synthetic. Nothing in this repository claims
Gen 1 hardware or firmware validation.

Before enabling a real bridge:

- [ ] Review the current official [Loxone API documentation](https://www.loxone.com/enen/kb/api/)
      for the exact Gen 1 firmware's `LoxAPP3.json` schema, authentication
      challenge, TLS/WebSocket and state/action semantics.
- [ ] Use a dedicated, least-privilege Miniserver account. Verify credentials
      remain only on the bridge host; confirm they are absent from gateway
      requests, logs, crash reports, Git, and browser storage.
- [ ] On a test installation, discover rooms, stable UUIDs, nested controls,
      room references, unknown controls, state IDs, and unassigned controls.
      Compare parser output with the Miniserver UI and verify no parent/child
      duplicates.
- [ ] Operate a supported test light with an explicit desired state. Confirm
      a wall-switch event reaches the open viewer, a command stays pending
      until matching state arrives, and expired commands are rejected.
- [ ] Disconnect and reconnect the bridge. Verify stale state is shown,
      controls are disabled while stale, reconnect uses backoff and refreshes
      the snapshot, and old commands are never replayed.
- [ ] Revoke the bridge credential and verify it cannot reconnect or read
      household state. Rotate credentials and test a new pairing.
- [ ] Confirm the bridge initiates outbound-only authenticated connections;
      no inbound home port or public Miniserver address is opened.

The current implementation verifies fixture parsing and simulator behavior
only. Official documentation details, Gen 1 auth/transport, physical switch
events, reconnect and credential revocation still require validation.

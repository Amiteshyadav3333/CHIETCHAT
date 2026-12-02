# Guest call links

An authenticated user can create an audio or video room from Settings, their profile, or Contact Info. The creator can send the guest link to the current chat, share it through the device share sheet, or copy it. The room API recognizes the owner’s signed-in session from either the shared link or the private host shortcut. Host enrollment refreshes the CSRF token before joining. Media permissions are requested before creating a seat, so a slow permission prompt cannot expire the seat. Copy link is available even on devices that support native sharing. Guests enter a display name and request admission in a public, call-only route. The host admits, declines, or removes guests. The room supports the host plus five guests and expires after one hour, or as soon as the host ends it.

```mermaid
flowchart LR
    Host["Host"] --> API["Call Links API"]
    Guest["Guest call page"] --> API
    API --> DB["Rooms, seats and signal queue"]
    Host <-->|"WebRTC audio and video"| Guest
```

The invite secret is in the URL fragment. The browser submits it in a join request body. Guest seats receive independent, short-lived credentials scoped to a single room. The database stores credential hashes. Guests cannot enroll as host, read another seat's signals, or signal before admission. The server removes stale seats from the roster and drops old signals. Expired records are cleaned up in bounded batches on link creation.

The Flask API owns authorization, admission, and signaling. It can share state across backend replicas through the application database. Participant browsers exchange media using WebRTC mesh. Media can travel through TURN on networks that require relay. Set the same `TURN_URLS` and shared `TURN_SECRET` used by the Calls deployment so the guest API can issue temporary relay credentials. Without them, the guest flow receives STUN servers only. The runtime schema and versioned migration create the room, seat and signal tables.

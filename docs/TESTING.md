# Manual multiplayer test

Use two machines on the same trusted network, or two app instances on one
machine. For a direct trusted-network test, allow TCP port `28878` through the
host firewall. For remote play, place the server behind an HTTPS reverse proxy
and set the clients' Server field to its `wss://` address. The app will use
HTTPS for media transfer automatically.

1. Start `pieceoff-server` on the host machine.
2. Open `pieceoff-app`, choose a short video or image, set the server address,
   then create a room. Release bundles carry a basic FFmpeg; for H.264/HEVC/AAC
   video each client accepts the in-app codec install once (or, from a source
   build, installs `ffmpeg` and `ffprobe`). Animated WebP
   and still images use the native Rust decoder.
   The row/column controls allow grids up to 400 pieces and limit each choice
   so the total stays within that cap.
3. Wait for the media upload to finish and share the room code.
4. On another client, enter the server WebSocket address and room code, then
   choose **Join**. The guest may leave local media unselected; the app fetches
   and verifies the room media automatically.
5. Drag pieces from the loose-piece tray onto the puzzle board on both clients
   and confirm movement and snapping appear on both. Ctrl-click multiple loose
   pieces and drag the selection; the other player should see the same movement
   and be prevented from taking the lease. The host should test play, pause,
   seek, loop range, and playback speed.
6. Briefly disconnect a client, then restore the connection. PieceOff retries
   automatically with increasing delays and rejoins the saved room. You can
   also choose **Rejoin** manually after a connection failure. Separately,
   close and reopen a client, enter the same room code, and choose **Rejoin**;
   room state and shared playback should synchronize from the server.
7. Stop and restart the server, then repeat the join check. Room snapshots and
   uploaded media persist under the server data directory by default.
   To check interrupted-upload recovery, stop the server before the first media
   upload finishes, restart it with the same data directory, and rejoin from
   the host client with the same local media selected. The room host should
   receive a fresh upload token and finish uploading the asset.
8. While the puzzle is open, choose **Save package…**. On a client pointed at
   another server, choose **Open package…** and create a room. Confirm the
   embedded media loads and the solved pieces, loose-piece layout, and paused
   video playhead are preserved under a new invite code.

9. Open **Videos** and add a second video. Wait for "uploading…" to clear,
   move a few pieces, then choose the second video. Everyone should switch at
   the same time and the pieces must stay where they were. Select the first
   video again; it resumes where it was left.
10. Set repeat to **All** and seek near the end of the playing video. The room
    should move on to the next video by itself, and nobody should see the
    first seconds of the same clip flash first. Set repeat to **Off** and let
    the last video end; playback should pause on its last frame.
11. Tick **Lock video**. The host's and guests' queue controls should be
    disabled and Next / Previous video should do nothing until unlocked.
12. Save a package with two videos, open it on another client, and confirm
    both videos are in the queue.

13. With a video of several gigabytes, create a room and watch the status line
    count bytes while it uploads; other rooms on the same server should keep
    uploading meanwhile. Pull the network cable on a guest mid-download and
    restore it: the download should continue from where it stopped, not start
    over. Seek around the loop controls once playing; FFmpeg seeks by keyframe,
    so jumps should land within a second or two, not stall.
14. Move the pointer over the table on one client. The other should see an
    arrow with that player's name follow it smoothly, sitting on any piece
    being dragged. Move the pointer off the board or switch to another window:
    the cursor should vanish at once. Untick More → **Show other players'
    cursors** and they should stop being drawn, and stay off after a restart.
15. Press Enter on one client, type a line, and press Enter: it should appear on
    both clients with that player's name in their cursor colour, and the other
    client's collapsed **Chat** button should count it as new. Press Esc while
    typing: the box lets go of the keyboard and shortcuts work again. Point at
    the table and press P: both clients should see a ring with the name for
    about 3 s. Join a third client: it should get the earlier chat. Leave and
    rejoin: your cursor, chat, and ping colour should not change.
16. Before anyone picks up a piece the progress readout shows no time. Pick one
    up: both clients' clocks start and agree to the second. Have everyone
    leave for a minute and come back: the clock resumes where it stopped.
    Finish the puzzle: both clocks stop at the same time and the card lists
    each player's pieces, most first, in their colours. **Play again** clears
    it. Untick More → **Show solve timer** to hide the readout clock. Finish
    a puzzle resumed from the library and its card on the shelf shows the
    best time.
17. With sound on, snap a piece into place, join two pieces, chat, and ping:
    each should make its own short sound on both clients (chat only on the
    other one), and finishing should chime once. Arrange the tray, restart,
    and rejoin: all silent. More → **Effects** changes their volume without
    touching the clip's volume, and works in a still-image room.
18. Press **H** over open table on one client: a tinted holder in that
    player's colour appears on both, labelled with its owner. Drop a few
    pieces in it. On the other client those pieces show a lock and
    "In <name>'s holder" on hover and cannot be picked up or marquee
    selected; Arrange leaves them alone. The owner drags the tab to move the
    holder (its pieces follow) and the corner to resize it; a spot on the
    board, the tray, or another holder shows red and is refused. Rename and
    remove it under **Holders**; removing leaves the pieces where they are.
    The owner leaves: the holder says "(away)" and still holds its pieces;
    rejoining under the same name reclaims it. A client with other settings
    (another `PIECEOFF_CLIENT_DIR`) joining under the owner's name is refused
    "That name is taken in this room…". While the owner is away the host
    sees **Release name** beside them under **Holders** (and can type any
    absent name in the players menu); releasing removes their holders and
    lets the other client join under the name. Without it, the name frees up
    10 minutes after the owner left. The host's **Clear** removes anyone's
    holder, and Play again clears all of them.
19. Join from a third client with **Watch only** ticked. Players see
    "· 1 watching" and no cursor from it; the spectator sees moves, cursors
    and pings, can chat, cannot drag pieces (a hint says so; dragging pans),
    has no Arrange or Holders menus, and cannot ping. With only the spectator
    left, its solve clock stops.
20. After a few drops, **More → Watch timelapse**: the replay starts from the
    scattered layout, steps animate, the scrub bar seeks both ways, the
    length menu changes the speed, and **Close** (or Esc) returns to the live
    room, which kept changing meanwhile. Finish the puzzle and use
    **Timelapse** on the finish card.
21. Create rooms with **Cut → Hexagons** and **Cut → Triangles**: the preview
    shows the cut, the guest sees the same shapes, neighbouring pieces
    (including a hexagon's diagonal neighbours) join when dropped close,
    pieces snap home, **Edges** shows only pieces with a flat border side,
    and **Arrange → Edges first** starts with the four corners.

For a one-machine smoke test, run a server and two app instances, choose a
different local WebSocket address in both apps, and join the room from the
second instance. Give each instance its own `PIECEOFF_CLIENT_DIR`: windows
sharing one settings directory share one player key, so the second window to
join under a name disconnects the first ("This name was opened in another
window or on another device using the same settings"). GUI, audio/video codec, and cross-platform checks must be run
on the target OS; automated builds do not verify those runtime integrations.

The automated server integration test
`two_clients_share_video_playback_and_saved_puzzle_progress` generates a short
MP4 with FFmpeg, creates a room, uploads it as host, downloads the verified
asset as guest, shares a piece move and host play/pause/seek/rate/loop updates
with both WebSocket clients, then verifies the moved piece and paused playback
state survive reload. The app test
`ffmpeg_probes_decodes_loops_and_seeks_a_generated_video` separately checks
decoded frames, loop wrap, and seeking. These use local generated media; they do
not replace a GUI/audio-device playtest with real users.

## Silent test runs

`cargo test` never plays audio: audio output, sound effects included, is
disabled under `cfg(test)`; effects are tested by inspecting their samples and
which events trigger them. For
visual/GUI runs use `scripts/visual-dev.sh`, which forces `PIECEOFF_NO_AUDIO=1`.
When generating test clips by hand, use no audio track (`-an`) or a silent one
(`-f lavfi -i anullsrc`), never a tone.
Audio plays inside the app process, so nothing can keep sounding after it exits.

## Automated end-to-end suite

`cargo test -p pieceoff-app e2e::` runs the multiplayer video slice without
people or a window: a real room server runs in the test process, two or three
real app instances run the same frame function the window calls
(`PieceOffApp::tick`), and real FFmpeg decodes a generated silent video. Players
talk to the server over real WebSockets and HTTP. It needs `ffmpeg` and
`ffprobe` on `PATH` (tests skip with a message otherwise) and takes about six
seconds. Covered:

- Create a room from a video, upload it, join from a second client that has no
  copy, download and verify it, and decode on both.
- The host sets a loop, plays, pauses, and seeks; the guest receives each, both
  show moving frames while playing, and the paused guest shows none.
- Both players solve the puzzle by moving alternating pieces.
- The guest leaves and rejoins from its recent rooms with progress, loop, and
  media intact.
- The server stops and restarts with both players connected: both reconnect on
  their own with progress, loop, and media intact, and playback resumes.
- A server crash (no shutdown save): every dropped piece survives, a piece being
  carried is freed, and it can be picked up again.
- A room the server no longer has (expired): the client stops retrying, says so,
  and keeps its local puzzle so it can be saved.
- The host's connection dies mid-upload (a throttled proxy is cut): a guest who
  has the file is made host, finishes the upload, a later joiner downloads a
  verified copy, and no partial file is left on the server.
- FFmpeg killed mid-playback is restarted by the worker; a decoder that gave up
  after its retries is restarted by the app once FFmpeg works again; a hung FFmpeg
  is killed by a watchdog; a video that decodes to nothing is reported, not
  retried forever.

`scripts/online-e2e.sh` runs one more, ignored by default: two app instances
against the real rooms Worker under a local `wrangler dev` (PieceOff Online's
settings, Turnstile replaced by a loopback stand-in), each through its own
cuttable proxy. It covers `/api/info` detection; linking the computer (the test
approves the link as the site page would) and the key stored under that origin;
creating a listed room with a built-in loop over HTTP and claiming it with the
resume token, with nothing uploaded or downloaded; the lobby listing with the
bundled title and quick match joining it; a snapped piece, chat refused in the
public room until the host turns it on, then a chat line seen by both, and the
lobby's progress; dropped networks with the same identity for the guest and the
host (the host role passes to a player who stayed, as on any room server, and
comes back once alone); delisting; the host removing the guest, who is told why,
does not reconnect, and is refused on rejoining; and the uploads-off refusal from
both the app and the Worker. It needs node and the Worker toolchain
(`worker/build.sh`) and takes about a minute.

Not covered, because it needs people or other machines: whether two listeners
hear the same moment (audio is off in every automated run), real network paths
and latency between machines, real pointer and keyboard input in two windows
(drag and snap are covered separately by `DragRig`), and Windows and macOS.

## Harder modes (manual, per release)

Automated tests cover the rules (core), the wire (server), the maths shared by
client and server, picking and drawing a turned piece, and the 1000-piece frame
cost (`cargo test --release -p pieceoff-app thousand_piece_board_frame_cost --
--ignored --nocapture`). Still by hand, on two machines:

- Create a room with **Rotate pieces**: pieces arrive turned; E / Q turns the
  piece under the pointer or the selection, also while dragging, and the mouse wheel turns a piece you are holding (even with the view locked); a turned piece
  dropped on its slot does not snap, an upright one does; both players see turns.
- **No hints** room: no reference image, ghost, still-frame assist, edge filter
  or edges-first tidy in the menus or by key.
- An older (v15) app is refused from a rotation room with an update message.

## Web play client (`web/`)

- **Unit tests and gate:** `scripts/web-check.sh` builds the core wasm, typechecks, runs the vitest suite (jsdom; the wasm is loaded for real, protocol tags are checked against the Rust enums), builds, enforces the size budget (initial JS + WASM + CSS gzip at most 400 KB; the lazy board chunk is reported), then packs the release tarball and checks it (`web/check-pack.mjs`: every file `play-app.json` and `builtin/manifest.json` name is present, both sha256 lists match, no sourcemaps/dev/spike/e2e files, relative imports resolve, budget again on the packed bytes, two packs are byte-identical). `scripts/check.sh --web` runs it, and `scripts/check.sh` does when `web/node_modules` exists.
- **Two-client e2e:** `scripts/web-e2e.sh` (or `scripts/web-check.sh --e2e`) starts a local rooms Worker (`wrangler dev`, uploads off, a loopback Turnstile verifier) and a page server, then runs `web/e2e/two-client.spec.ts` in headless Chromium (Playwright): create, invite link, join, drag and snap, chat, reload resume, host controls, 25 pick-up/drop rounds that must leave no lease held, kick, plus interruptions (pointercancel, window blur, reload and socket cut mid-drag), a phone profile (touch drag, second-finger cancel, long-press, pinch), and a rotation room (created with **Rotate pieces**: a held turned piece is turned upright with the wheel and E while the other client sees each turn, then dropped home and snaps; a turned piece dropped on its slot does not). A **film room** test creates a room on the first catalog film: the page streams it from the Worker with Range and CORS (checked from a real browser, including the exposed `Content-Range`), sound starts muted, About shows the credit, a second client joins by invite and a piece drag works while the film plays; where the Chromium can decode H.264 it also checks both videos near the same position (Playwright's Chromium usually cannot, so the test then annotates and checks the network only). The Worker is seeded with the smallest catalog files from `catalog/fixtures/` (or `PIECEOFF_CATALOG_OUT`, default `/mnt/encrypted/projects/pieceoff-catalog/out`) in its local R2. Any uncaught page error fails the test. It needs `wrangler` deps (`worker/`), Playwright's Chromium 1200 in `~/.cache/ms-playwright`, and about a minute. Not covered: a real OS focus loss, a true transport outage, iOS/Android engines.
- **Release asset smoke:** unpack `dist/pieceoff-web-<version>.tar.gz` into a directory served under `/play-app/` and open a page that loads `/play-app/play.js`; the lobby must render with no 404s (done for 0.2.1 in headless Chromium: the tarball unpacked under a `/play-app/` sub-path served the lobby with no failed requests).

### Manual device matrix (web client)

Real devices are the only answer for video-in-WebGL and touch feel. Fill one row per device and run; keep old rows. "60fps@400" is a 400-piece room with a built-in loop, measured with the dev page (`web/dev/play.html` through `node web/dev/serve.mjs`, LAN reachable) or Safari/Chrome remote devtools. Cells marked PENDING (owner) have not been tested by anyone; nothing here is inferred.

| Device | OS / browser version | Video-in-WebGL plays | 60fps@400 | Touch drag / pinch / long-press | Keyboard / chat | Notes | Date |
| --- | --- | --- | --- | --- | --- | --- | --- |
| iPhone (iOS Safari) | PENDING (owner) | PENDING (owner) | PENDING (owner) | PENDING (owner) | PENDING (owner) | Highest risk: muted inline autoplay, `texImage2D(video)`, Low Power Mode, `requestVideoFrameCallback` needs 15.4+ | PENDING (owner) |
| Android phone (Chrome) | PENDING (owner) | PENDING (owner) | PENDING (owner) | PENDING (owner) | PENDING (owner) | | PENDING (owner) |
| Desktop Chrome (headless, AMD RX 580, ANGLE/GL, 1280x800 @ DPR 2, Linux) | Google Chrome (headless), Playwright 1.49 driving `/usr/bin/google-chrome` | yes, 12 fps loop delivered at 12 fps | yes: 400 jigsaw 16.67 ms avg / 16.8 p95, 0% over 20 ms (vsync-capped); 1000 jigsaw 16.67 / 16.8 | not applicable (emulated touch only: covered by `web-e2e` phone profile on Chromium) | e2e: chat both ways, name prompt | Renderer spike (`web/dev/spike.html`, same GL code as the client), GPU otherwise idle. Software GL (SwiftShader) is not representative: 62-86 ms avg at DPR 2 | 2026-11-15 |
| Desktop Chrome (headless, same machine, v16 re-run) | Google Chrome 157 (headless), Playwright 1.49 driving `/usr/bin/google-chrome` | yes, 12 fps loop delivered at 12 fps in every case | yes on an idle GPU: 400 and 1000 (all cuts, upright and turned) at 16.67 ms avg, p95 at most 16.8; with the GPU shared, 1000 pieces drop to 24-36 ms avg (see "1000 pieces in the browser" below) | not applicable | not run | Renderer spike with `turned=1` for v16 rotation rooms | 2026-11-16 |
| Desktop Chrome (interactive, real display) | PENDING (owner) | PENDING (owner) | PENDING (owner) | n/a | PENDING (owner) | | PENDING (owner) |
| Desktop Firefox | PENDING (owner) | PENDING (owner) | PENDING (owner) | n/a | PENDING (owner) | Not run in e2e (Chromium only) | PENDING (owner) |
| Desktop Safari (macOS) | PENDING (owner) | PENDING (owner) | PENDING (owner) | n/a | PENDING (owner) | | PENDING (owner) |

### 1000 pieces in the browser (v16)

Protocol v16 raises the cap to 1000 pieces (50 a side) and the web create form
offers the desktop's presets up to **Mega · 1000** (with the desktop's "large
boards need a fast device" note over 400). Measured, not assumed, with the
renderer spike in bench mode (continuous redraw; frame time is throughput, last
120 frames), 1280x800 at DPR 2 (2560x1600 canvas), a 12 fps built-in loop
playing into the texture; `turned=1` puts every piece at a quarter turn as a
rotation room scatters them. Run: `cd web && npm run spike`, then
`python3 web/dev/spike-bench.py OUT /usr/bin/google-chrome` (Python Playwright)
loads `/dev/spike.html?pieces=N&cut=C[&turned=1]`, waits 4 s, reads
`window.__spike`, drags piece 0 across 200 px and reads it again.

2026-11-16, headless Chrome 157, ANGLE/GL on an AMD RX 580, two runs minutes
apart. The first ran while another process kept that GPU 100% busy
(`gpu_busy_percent`; host load average 45-58 on 96 threads); for the second the
GPU was otherwise idle (`gpu_busy_percent` 0 right after).

| case | idle GPU: avg / p95 ms, > 20 ms, JS ms | idle GPU: during a drag avg / p95 | contended GPU: avg / p95 ms, > 20 ms, JS ms | contended: during a drag avg / p95 | vertices | mesh build ms (idle / contended) |
| --- | --- | --- | --- | --- | --- | --- |
| 400 jigsaw | 16.67 / 16.8, 0%, 1.19 | 16.67 / 16.8 | 16.80 / 16.8, 1%, 3.29 | 18.89 / 33.3 | 8 000 | 24.8 / 55.8 |
| 1000 jigsaw | 16.67 / 16.8, 0%, 1.21 | 16.67 / 16.7 | 24.31 / 66.6, 28%, 10.38 | 31.25 / 66.7 | 20 000 | 48.2 / 102.5 |
| 1000 hexagon | 16.67 / 16.8, 0%, 2.08 | 16.67 / 16.7 | 29.30 / 66.7, 48%, 14.79 | 29.86 / 66.7 | 29 108 | 46.8 / 48.8 |
| 1000 triangle | 16.67 / 16.7, 0%, 2.26 | 16.67 / 16.8 | 32.08 / 66.7, 52%, 16.14 | 34.44 / 66.8 | 24 256 | 36.3 / 40.1 |
| 1000 jigsaw, turned | 16.67 / 16.7, 0%, 1.43 | 16.67 / 16.7 | 36.11 / 83.3, 58%, 19.24 | 33.75 / 66.7 | 20 000 | 51.0 / 58.2 |
| 1000 hexagon, turned | 16.67 / 16.8, 0%, 2.13 | 16.67 / 16.8 | 32.22 / 66.7, 48%, 17.07 | 31.11 / 66.8 | 29 108 | 55.1 / 51.7 |

In every case the 12 fps loop was delivered at 12 fps, on-demand rendering
idled at the video rate (12-13 renders/s), and there were no console or page
errors. What this shows: on this desktop GPU, 1000 pieces (upright or turned,
any cut) hold the 60 Hz vsync cap with 1.2-2.3 ms of JS a frame, drags
included; when the GPU is shared with other work, 1000 pieces drop to about
30-40 fps (p95 67-83 ms) while 400 stay at 60. Turned pieces cost nothing
measurable on an idle GPU; under contention they ran 3-12 ms slower, within a
spread this run cannot separate from noise. What it does not show: any phone or
integrated GPU. **1000 pieces on a real iPhone or Android phone: PENDING
(owner)**; until then treat Mega as desktop-class, as the form's note says.

## Playtest log

### 2026-10-08: automated two-client video run (real server, real FFmpeg, silent)

Ran the suite above. It found and fixed four defects that the 2026-10-05 manual
run could not have shown:

- **Events overtaking each other.** The server broadcast a change after
  releasing the room lock, so two concurrent changes could reach clients in the
  wrong order, and a client discards anything older than what it has. Under load
  the host never learned its media upload had finished (the status stayed on
  "Uploading media…"), and two players' piece moves could in principle drop one
  another. Events are now sent under the lock, in revision order; a regression
  test fails three times in six against the old code.
- **Reconnect forever.** A client reconnecting to a room the server had expired
  retried every 30 seconds without end. It now stops and says the room is gone.
- **A hung FFmpeg froze the worker**, which then ignored seeks and leaving. A
  watchdog kills an FFmpeg stuck in a read for 10 s.
- **A decoder that gave up stayed dead** unless the host happened to send a
  playback update. The app now restarts it every 2 s within a small budget, and
  More → Restart video is the manual way out.

The gate for milestone 3 (create, solve, leave, rejoin a video puzzle with
progress and loop settings intact) passes in this setup, including across a
server restart and a crash.


### 2026-10-05: scripted two-client run (virtual displays, silent)

Host and guest ran as two `pieceoff-app` processes on separate Xvfb displays
against one local server (`scripts/visual-dev.sh`; guest on a second display).

Verified:

- Host picks a video, chooses "Use the full video", creates a room; media
  uploads and the room auto-plays its loop.
- Guest joins by invite code with no local media, downloads and verifies the
  media, and shows the loop in step with the host (position readout matches).
- A piece dragged by the host moves from the tray onto the board on the guest
  without any guest input (this exposed that network threads did not wake the
  UI; fixed with `WakingSender`).
- Host restart and "Play again" scatter all pieces for everyone, including when
  the host was promoted after a server restart.

Covered later by the automated suite (2026-10-08, above): reconnect after a drop,
host handoff during an upload, and progress recovery after a server restart.

Still needing people and an audio device:

- Audible audio sync between two machines, and audio after seek/loop wrap.
- Play on two real machines over a real network, on each operating system.

## Manual: the in-app codec install (needs each OS)

Run on every platform you ship; none of this is covered by automated tests
beyond the manifest, download, and unpack unit tests in `codec_pack.rs`.

1. Start from a release bundle with nothing on `PATH` and no `codecs` folder in
   the app data directory. **You → Media tools** shows "Video codecs: H.264,
   HEVC and AAC are not installed."
2. Open an H.264 MP4. The consent window appears (host, size, license, patent
   note). **Not now** leaves the video unloaded; **Open anyway** continues
   without codecs.
3. Open it again and choose **Install video codecs**. The progress bar moves,
   **Cancel** stops cleanly (no `codecs.installing` folder left), and a second
   attempt succeeds. The video then loads and plays with sound.
4. Check `<data>/codecs/INSTALLED.txt` and that **Media tools** now says the
   codecs are available; **Remove downloaded codecs** returns to step 1.
5. Unplug the network and retry: a clear error, and the prompt stays open.
6. Windows: SmartScreen and antivirus may inspect the downloaded `ffmpeg.exe`;
   macOS: confirm the downloaded programs run without a Gatekeeper prompt
   (they are fetched by the app, not a browser).
`cargo test -p pieceoff-app -- --ignored real_pack` runs the real download.

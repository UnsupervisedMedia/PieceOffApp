#!/bin/sh
# Publish the curated catalog's media to the rooms Worker's R2 bucket.
#
#   scripts/publish-catalog.sh [--from DIR] [--bucket NAME] [--apply]
#
# DRY RUN by default: validates everything and prints what would be uploaded,
# touching nothing. --apply uploads (each file, idempotently: the key is the
# content hash). Nothing here deploys the Worker or the site.
#
#   DIR     the catalog producer's output: catalog.json + <sha256>.mp4 + <sha256>.jpg
#           (default /mnt/encrypted/projects/pieceoff-catalog/out)
#   NAME    the R2 bucket bound as MEDIA in worker/wrangler.jsonc (default pieceoff-media)
#
# Checks before anything is uploaded (dry run and --apply alike):
#   1. DIR/catalog.json is valid (scripts/gen-catalog.py) and equals the
#      committed catalog/catalog.json, so the core, the web manifest and the
#      bytes cannot disagree (run `scripts/gen-catalog.py --from DIR` and commit
#      first if it does not).
#   2. every mp4 and poster exists, its sha256 (mp4) / name matches, its size
#      matches catalog.json, mp4s are H.264 with the moov atom up front
#      (`-movflags +faststart`: Safari and Range streaming need it).
#   3. each file is under 300 MiB (wrangler's single-upload limit; use rclone or
#      the S3 API for a larger one).
# Objects are written to catalog/<sha256>.mp4 and .jpg with
# `Cache-Control: public, max-age=31536000, immutable`. Needs wrangler logged in
# (CLOUDFLARE_API_TOKEN with R2 edit) for --apply. Publish BEFORE deploying a
# Worker whose core lists the new entries (docs/DEPLOYMENT.md "Curated catalog").
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
FROM=/mnt/encrypted/projects/pieceoff-catalog/out
BUCKET=pieceoff-media
APPLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="$2"; shift 2 ;;
    --bucket) BUCKET="$2"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "usage: scripts/publish-catalog.sh [--from DIR] [--bucket NAME] [--apply]" >&2; exit 2 ;;
  esac
done
[ -f "$FROM/catalog.json" ] || { echo "no $FROM/catalog.json" >&2; exit 1; }

echo "== catalog: source $FROM"
# 1. The committed catalog must equal the source (gen-catalog normalises order).
PLAN=$(python3 - "$ROOT" "$FROM" <<'PY'
import hashlib, json, os, subprocess, sys
root, src = sys.argv[1:3]
sys.path.insert(0, os.path.join(root, "scripts"))
src_entries = json.load(open(os.path.join(src, "catalog.json"), encoding="utf-8"))
committed = json.load(open(os.path.join(root, "catalog", "catalog.json"), encoding="utf-8"))
key = lambda e: e["sha256"]
norm = lambda es: sorted(({k: e[k] for k in sorted(e)} for e in es), key=key)
if norm(src_entries) != norm(committed):
    print("ERROR catalog/catalog.json differs from the source: run scripts/gen-catalog.py --from DIR, run the tests and commit first", file=sys.stderr)
    sys.exit(1)
LIMIT = 300 * 1024 * 1024
total = 0
problems = []
lines = []
for e in committed:
    mp4, poster = os.path.join(src, e["mp4"]), os.path.join(src, e["poster"])
    for path in (mp4, poster):
        if not os.path.isfile(path):
            problems.append(f"{e['id']}: missing {os.path.basename(path)}")
    if problems and not (os.path.isfile(mp4) and os.path.isfile(poster)):
        continue
    size = os.path.getsize(mp4)
    if size != e["bytes"]:
        problems.append(f"{e['id']}: size {size} != catalog bytes {e['bytes']}")
    h = hashlib.sha256()
    with open(mp4, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    if h.hexdigest() != e["sha256"]:
        problems.append(f"{e['id']}: sha256 of the mp4 is {h.hexdigest()}, catalog says {e['sha256']}")
    with open(mp4, "rb") as f:
        head = f.read(1 << 20)
    if b"moov" not in head:
        problems.append(f"{e['id']}: moov atom is not in the first MiB (re-mux with -movflags +faststart)")
    try:
        codec = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", mp4],
                               capture_output=True, text=True, check=True).stdout.strip()
        if codec != "h264":
            problems.append(f"{e['id']}: video codec {codec}, expected h264")
    except (OSError, subprocess.CalledProcessError):
        print(f"WARN ffprobe unavailable: codec of {e['id']} not checked", file=sys.stderr)
    for path in (mp4, poster):
        if os.path.getsize(path) >= LIMIT:
            problems.append(f"{e['id']}: {os.path.basename(path)} is over 300 MiB (use rclone / the S3 API)")
    with open(poster, "rb") as f:
        if f.read(3) != b"\xff\xd8\xff":
            problems.append(f"{e['id']}: poster is not a JPEG")
    total += size + os.path.getsize(poster)
    lines.append(f"{e['mp4']}\tvideo/mp4\t{size}")
    lines.append(f"{e['poster']}\timage/jpeg\t{os.path.getsize(poster)}")
for p in problems:
    print("ERROR " + p, file=sys.stderr)
if problems:
    sys.exit(1)
print(f"# {len(committed)} entries, {len(lines)} files, {total / 1048576:.1f} MiB")
print("\n".join(lines))
PY
) || exit 1
echo "$PLAN" | sed -n 1p | sed 's/^# /== plan: /'
echo "$PLAN" | sed 1d | while IFS='	' read -r name type size; do
  echo "  $BUCKET/catalog/$name  ($type, $size bytes)"
done

if [ "$APPLY" -ne 1 ]; then
  echo "DRY RUN: nothing was uploaded. Re-run with --apply to upload to the R2 bucket '$BUCKET'."
  exit 0
fi

echo "== uploading to R2 bucket $BUCKET (remote)"
cd "$ROOT/worker"
[ -d node_modules ] || npm ci --no-audit --no-fund
echo "$PLAN" | sed 1d | while IFS='	' read -r name type size; do
  echo "put catalog/$name"
  npx wrangler r2 object put "$BUCKET/catalog/$name" --file "$FROM/$name" --content-type "$type" \
    --cache-control "public, max-age=31536000, immutable" --remote
done
echo "uploaded. Check one: curl -sI -H 'Range: bytes=0-99' https://rooms.pieceoff.app/api/catalog/<sha256>.mp4  (expect 206, Content-Range, Accept-Ranges)"

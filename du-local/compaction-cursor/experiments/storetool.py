"""Read-only inspector for cursor-agent chat stores (copies the db first)."""
import sqlite3, sys, json, hashlib, shutil, tempfile, os
def open_store(chat_dir):
    tmp = tempfile.mkdtemp(); shutil.copy(os.path.join(chat_dir, "store.db"), tmp)
    db = sqlite3.connect(os.path.join(tmp, "store.db"))
    meta = json.loads(bytes.fromhex(db.execute("select value from meta where key='0'").fetchone()[0]))
    blobs = {k: bytes(v) for k, v in db.execute("select id,data from blobs")}
    return meta, blobs
def varint(b, i):
    s = r = 0
    while True:
        c = b[i]; i += 1; r |= (c & 0x7f) << s; s += 7
        if c < 0x80: return r, i
def fields(b):
    i = 0
    while i < len(b):
        key, i = varint(b, i); f, w = key >> 3, key & 7
        if w == 0: v, i = varint(b, i); yield f, "int", v
        elif w == 2: n, i = varint(b, i); yield f, "len", b[i:i+n]; i += n
        elif w == 1: yield f, "f64", b[i:i+8]; i += 8
        elif w == 5: yield f, "f32", b[i:i+4]; i += 4
        else: raise ValueError(f"wire type {w}")
def describe(v, blobs):
    h = v.hex()
    if len(v) == 32 and h in blobs:
        d = blobs[h]
        return f"ref {h[:10]} " + (f"json:{json.loads(d)['role']}" if d[:1] == b"{" else "node")
    try:
        t = v.decode("utf-8")
        if t.isprintable() or "\n" in t: return "str " + repr(t[:90])
    except UnicodeDecodeError: pass
    return None
def dump(b, blobs, ind=0, depth=0, maxdepth=4):
    for f, t, v in fields(b):
        if t != "len": print(" " * ind + f"#{f} {t} {v if t=='int' else ''}"); continue
        d = describe(v, blobs)
        if d is not None: print(" " * ind + f"#{f} {d}"); continue
        try:
            list(fields(v))
            if depth < maxdepth: print(" " * ind + f"#{f} msg"); dump(v, blobs, ind + 2, depth + 1); continue
        except Exception: pass
        print(" " * ind + f"#{f} bytes[{len(v)}]")
if __name__ == "__main__":
    meta, blobs = open_store(sys.argv[1])
    target = sys.argv[2] if len(sys.argv) > 2 else meta["latestRootBlobId"]
    target = next(k for k in blobs if k.startswith(target))
    dump(blobs[target], blobs)

"""Open a cursor-agent chat in its interactive UI through a pty, run /summarize, then exit."""
import os, pty, sys, time, select, re, struct, fcntl, termios
sid, cwd = sys.argv[1], sys.argv[2]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvp("cursor-agent", ["cursor-agent", "--trust", "--model", "composer-2.5", "--resume", sid])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
log = open("drive-summarize.log", "wb")
def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            try: data = os.read(fd, 65536)
            except OSError: return
            log.write(data); log.flush()
def send(text):
    for ch in text:
        os.write(fd, ch.encode()); time.sleep(0.05)
pump(8)                 # let the UI load the chat
send("/summarize"); pump(1.5)
os.write(fd, b"\r"); pump(60)   # summarizing
os.write(fd, b"\x03"); pump(1); os.write(fd, b"\x03"); pump(2)
try: os.kill(pid, 9)
except ProcessLookupError: pass
plain = re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07", b"", open("drive-summarize.log","rb").read()).decode("utf-8","ignore")
lines = [l for l in plain.splitlines() if l.strip()]
print("\n".join(lines[-25:]))

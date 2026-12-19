"""Optional silent, loopback-only signal test for the native Firefox smoke run."""
import http.server
import io
import math
import struct
import threading
import wave


def tone():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(48000)
        cycle = b"".join(struct.pack("<h", round(1200 * math.sin(2 * math.pi * i / 48))) for i in range(48))
        stream.writeframes(cycle * 1000)
    return buffer.getvalue()


# The zero-gain sink is wired before playback. The analyser samples upstream
# from it so the test needs neither audible output nor recording permission.
PAGE = b"""<!doctype html><meta charset="utf-8"><audio loop></audio>
<script>
window.result = (async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const audio = document.querySelector("audio");
  const ctx = new AudioContext();
  const source = ctx.createMediaElementSource(audio);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 4096;
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(analyser);
  analyser.connect(sink);
  sink.connect(ctx.destination);
  const samples = new Float32Array(analyser.fftSize);
  const peaks = [];
  try {
    audio.src = "/tone.wav";
    await Promise.all([audio.play(), ctx.resume()]);
    await wait(550);
    for (const volume of [1, 0.5, 0.25, 0]) {
      audio.volume = volume;
      await wait(310);
      let peak = 0;
      for (let i = 0; i < 3; i++) {
        analyser.getFloatTimeDomainData(samples);
        peak = Math.max(peak, ...samples.map(Math.abs));
        await wait(40);
      }
      peaks.push(Number((peak * 32768 / 1200).toFixed(4)));
    }
    return peaks;
  } finally {
    audio.pause();
    await ctx.close();
  }
})().catch(error => String(error));
</script>"""


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/tone.wav":
            content_type, data = "audio/wav", tone()
        elif self.path == "/":
            content_type, data = "text/html", PAGE
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def measure(request, session, label):
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            request("POST", session + "/url", {"url": f"http://127.0.0.1:{server.server_port}/"})
            peaks = request("POST", session + "/execute/async", {
                "script": """
                    const done = arguments[0];
                    Promise.race([window.result, new Promise(resolve =>
                      setTimeout(() => resolve("audio playback timed out"), 10000))]).then(done);
                """,
                "args": [],
            })
        finally:
            server.shutdown()
            worker.join()
    print(f"Audio {label} at 100 / 50 / 25 / 0% player volume: {peaks}", flush=True)
    if not isinstance(peaks, list) or len(peaks) != 4 or not all(isinstance(x, (int, float)) for x in peaks):
        raise AssertionError(f"Signal measurement unavailable: {peaks!r}")
    return peaks


def verify(request, session, popup, reference):
    neutral = measure(request, session, "100%")
    request("POST", session + "/url", {"url": popup})
    request("POST", session + "/execute/async", {
        "script": """
            const done = arguments[0];
            browser.storage.local.set({globalVolume: 150, useLimiter: false}).then(() => done(true));
        """,
        "args": [],
    })
    boosted = measure(request, session, "150%")
    # Reject a silent/broken audio backend even if all three runs match.
    if any(abs(a - b) > 0.015 for a, b in zip(reference, [1, 0.5, 0.25, 0])):
        raise AssertionError(f"Unexpected native reference: {reference!r}")
    for factor, measured in [(1, neutral), (1.5, boosted)]:
        if any(abs(native * factor - actual) > 0.015 for native, actual in zip(reference, measured)):
            raise AssertionError(f"Expected {factor} times {reference!r}, measured {measured!r}")
    print("Audio signal: PASS", flush=True)

/* Laser Target - Duolingo-ish PWA */
let video, canvas, ctx, overlay, octx;
let running = false;
let rafId = null;
let detections = 0;
let installPromptEvent = null;

// Detection parameters (tuned for brief red laser flashes)
const cfg = {
  // EMA smoothing for overall scene brightness (to resist exposure changes)
  emaAlpha: 0.15,
  // Min count of "red-dominant" pixels to consider a hit (scaled by frame size)
  basePixelCountFactor: 0.002, // 0.2% of pixels
  // Red dominance threshold (R - max(G,B) >= threshold)
  redDom: 80,
  // Confirm within N consecutive frames
  consecutive: 2,
  // Downscaled processing size for performance
  w: 320, h: 180
};

let brightnessEma = 0;
let consec = 0;

// WebAudio "steel hit" sound
let audioCtx = null;
function steelHit() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  const now = audioCtx.currentTime;
  // A quick metallic ping: frequency sweep + short noise burst
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  const noise = audioCtx.createBufferSource();
  // noise buffer
  const buffer = audioCtx.createBuffer(1, audioCtx.sampleRate * 0.08, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i=0; i<data.length; i++) data[i] = (Math.random()*2-1) * Math.exp(-i/(data.length*0.5));
  noise.buffer = buffer;
  const ng = audioCtx.createGain();
  ng.gain.setValueAtTime(0.35, now);
  ng.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

  // tone
  osc.type = "triangle";
  osc.frequency.setValueAtTime(1400, now);
  osc.frequency.exponentialRampToValueAtTime(620, now + 0.18);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.6, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

  noise.connect(ng).connect(gain);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  noise.start(now);
  osc.start(now);
  noise.stop(now+0.09);
  osc.stop(now+0.23);
}

function lerp(a,b,t){return a+(b-a)*t}
function clamp(x, lo, hi){return Math.max(lo, Math.min(hi, x))}

async function init() {
  video = document.getElementById("video");
  overlay = document.getElementById("overlay");
  octx = overlay.getContext("2d", { willReadFrequently: true });

  canvas = document.createElement("canvas");
  canvas.width = cfg.w;
  canvas.height = cfg.h;
  ctx = canvas.getContext("2d", { willReadFrequently: true });

  document.getElementById("startBtn").addEventListener("click", start);
  document.getElementById("stopBtn").addEventListener("click", stop);
  document.getElementById("resetBtn").addEventListener("click", reset);
  document.getElementById("enterBtn").addEventListener("click", ()=>{
    document.getElementById("splash").classList.remove("show");
    document.getElementById("splash").classList.add("hide");
  });

  document.getElementById("helpBtn").addEventListener("click", ()=>{
    document.getElementById("helpDialog").showModal();
  });
  document.getElementById("closeHelp").addEventListener("click", ()=>{
    document.getElementById("helpDialog").close();
  });

  // Capture install prompt
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPromptEvent = e;
    const btn = document.getElementById("installBtn");
    btn.hidden = false;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await installPromptEvent.prompt();
      } finally {
        btn.hidden = true;
      }
    };
  });

  // Register SW
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("service-worker.js"); } catch {}
  }
}

async function start() {
  if (running) return;
  running = true;
  document.getElementById("startBtn").disabled = true;
  document.getElementById("stopBtn").disabled = false;

  const constraints = {
    audio: false,
    video: {
      facingMode: { ideal: "environment" },
      width: { ideal: 1280 },
      height: { ideal: 720 }
    }
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject = stream;
    await video.play();
    fitOverlay();
    loop();
  } catch (err) {
    alert("Camera error: " + err.message);
    stop();
  }
}

function stop() {
  running = false;
  document.getElementById("startBtn").disabled = false;
  document.getElementById("stopBtn").disabled = true;
  if (rafId) cancelAnimationFrame(rafId);
  if (video && video.srcObject) {
    video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = null;
  }
}

function reset() {
  detections = 0;
  document.getElementById("count").textContent = detections;
  brightnessEma = 0;
  consec = 0;
  octx.clearRect(0,0,overlay.width, overlay.height);
}

function fitOverlay() {
  const rect = video.getBoundingClientRect();
  overlay.width = rect.width;
  overlay.height = rect.height;
}

window.addEventListener("resize", fitOverlay);

function loop() {
  if (!running) return;
  rafId = requestAnimationFrame(loop);

  if (video.readyState < 2) return;
  // Draw video to small canvas
  ctx.drawImage(video, 0, 0, cfg.w, cfg.h);
  const img = ctx.getImageData(0, 0, cfg.w, cfg.h);
  const data = img.data;

  // Read UI sliders
  const sensitivity = Number(document.getElementById("sensitivity").value); // 10..80
  const redDom = Number(document.getElementById("redness").value); // 20..140
  cfg.redDom = redDom;
  const pixelThresh = Math.max(2, Math.floor(cfg.w * cfg.h * cfg.basePixelCountFactor * (80/sensitivity)));

  // Compute mean brightness and red-dominant mask
  let sumLuma = 0;
  let redPixels = 0;
  let maxX = -1, maxY = -1;
  let maxRedDom = 0;

  for (let y=0; y<cfg.h; y+=2) { // stride by 2 for speed
    for (let x=0; x<cfg.w; x+=2) {
      const idx = (y*cfg.w + x) * 4;
      const r = data[idx], g = data[idx+1], b = data[idx+2];
      const luma = (0.2126*r + 0.7152*g + 0.0722*b);
      sumLuma += luma;
      const rd = r - Math.max(g,b);
      if (rd >= cfg.redDom && r > 100) {
        redPixels++;
        if (rd > maxRedDom) { maxRedDom = rd; maxX = x; maxY = y; }
      }
    }
  }

  const totalSamples = (cfg.w/2)*(cfg.h/2);
  const meanBrightness = sumLuma / totalSamples;
  if (brightnessEma === 0) brightnessEma = meanBrightness;
  brightnessEma = lerp(brightnessEma, meanBrightness, cfg.emaAlpha);

  // Basic exposure guard: ignore spikes that are just global exposure change
  const exposureJump = Math.abs(meanBrightness - brightnessEma);
  const exposureOk = exposureJump < 15; // if too large, camera adjusting exposure — skip

  const hitNow = exposureOk && redPixels >= pixelThresh;

  if (hitNow) {
    consec++;
    if (consec >= cfg.consecutive) {
      // Fire!
      detections++;
      document.getElementById("count").textContent = detections;
      steelHit();
      flashMarker(maxX, maxY);
      consec = 0;
    }
  } else {
    consec = Math.max(0, consec-1);
  }
}

function flashMarker(px, py) {
  // Draw a quick circle on overlay where the strongest red pixel was
  if (px < 0) return;
  const vw = video.videoWidth || cfg.w;
  const vh = video.videoHeight || cfg.h;
  const sx = overlay.width * (px / cfg.w);
  const sy = overlay.height * (py / cfg.h);
  octx.save();
  octx.strokeStyle = "#16a085";
  octx.lineWidth = 4;
  octx.beginPath();
  octx.arc(sx, sy, Math.max(12, overlay.width*0.03), 0, Math.PI*2);
  octx.stroke();
  octx.restore();
  // fade
  setTimeout(()=>{
    octx.clearRect(0,0,overlay.width, overlay.height);
  }, 160);
}

// Kick off
window.addEventListener("load", init);

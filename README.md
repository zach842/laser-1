# Laser Timer PWA — Bullseye v2

**Bullseye-only** build with improved scoring and reliable audio.

### Fixes
- Prevents random "1" scores by requiring ArUco **calibration** (homography) before scoring.
- Uses **HSV** detection for red laser flashes.
- Sounds use **WebAudio** after START press (works on iOS/Android); small WAVs included as fallback.

### Use
1) Place bullseye with corner ArUco (10–13).  
2) Press **START** → show markers until status says **Calibrated**.  
3) 10s countdown with beeps → shoot brief laser flashes.  
4) Steel *ping* and score overlay per hit.  
5) 5/10/25 shots end the string.

Edit ring sizes / points in `main.js` (`BULLSEYE` constant).

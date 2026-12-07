# Digital twin: calibrate the scanner on the pitch and step-height standard (pits 180 nm deep on a 10 µm pitch),
# with your own NumPy measurement next to the built-in one.
import numpy as np
import afmview as av

afm = av.connect()
afm.profile(xCal=1.04, zCal=0.94)          # pretend this scanner is miscalibrated (on a real AFM you would not know)
afm.set(mode="tapping", specimen="grating", scan_size_um=40, lines=256, integral_gain=4)
a = afm.acquire()
h, px = a.height.astype(float), a.pixel_nm / 1000          # nm, and µm per pixel as the instrument believes

# flatten on the top surface only: a plane through everything tilts toward the pits
yy, xx = np.mgrid[: h.shape[0], : h.shape[1]]
top = np.ones(h.shape, bool)
for _ in range(5):
    c = np.linalg.lstsq(np.c_[xx[top], yy[top], np.ones(top.sum())], h[top], rcond=None)[0]
    f = h - (c[0] * xx + c[1] * yy + c[2])
    lo, hi = np.percentile(f, [5, 95])
    top = f > (lo + hi) / 2
step = np.median(f[top]) - np.median(f[~top & (f < lo + 0.2 * (hi - lo))])     # nm, away from the walls

# pitch: the first repeat of the mean profile's autocorrelation, refined by a parabola
p = f.mean(axis=0) - f.mean()
ac = np.correlate(p, p, "full")[len(p) - 1 :] / (len(p) - np.arange(len(p)))
rising = np.argmax(np.diff(ac) > 0)                        # past the central peak
lag = rising + np.argmax(np.diff(ac[rising:]) < 0)          # the first maximum after it: one pitch
lag = lag + 0.5 * (ac[lag - 1] - ac[lag + 1]) / (ac[lag - 1] - 2 * ac[lag] + ac[lag + 1])
pitch = lag * px

print(f"step {step:.1f} nm (certified 180), pitch {pitch:.3f} µm (certified 10)")
print(f"my calibration:  Z × {180 / step:.4f}, X × {10 / pitch:.4f}")
r = afm.analyze("calibrate_scanner")
print("built-in:        Z × {zCal:.4f}, X × {xCal:.4f}".format(**r["values"]))
# store the measured calibration in the twin: the profile now describes this instrument
prof = afm.profile(xCal=round(10 / pitch, 4), zCal=round(180 / step, 4))
print("profile:", {k: prof[k] for k in ("xCal", "zCal")})
av.show(f, "flattened height (nm)")

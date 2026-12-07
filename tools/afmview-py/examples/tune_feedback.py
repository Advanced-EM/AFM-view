# Tune the feedback loop: sweep the integral gain over the grating's vertical walls and compare trace with retrace.
# With too little gain the tip lags behind every edge, so the two scan directions disagree; with too much the loop
# rings. The script sees what an operator sees: the images, and the warning the instrument shows.
import numpy as np
import afmview as av

afm = av.connect()
afm.set(mode="tapping", specimen="grating", scan_size_um=30, scan_rate_Hz=1, lines=128, proportional_gain=5)
rows = []
for gain in [0.5, 1, 2, 3, 4, 6, 8, 10, 12]:
    afm.integral_gain = gain
    a = afm.acquire()
    mismatch = np.sqrt(np.mean((a["height_sensor_trace"] - a["height_sensor_retrace"]) ** 2))    # nm
    error = np.sqrt(np.mean(a["amplitude_error_trace"] ** 2))                                    # mV left uncorrected
    warning = afm.state()["warning"]
    rows.append((gain, mismatch, error, warning))
    print(f"integral gain {gain:4.1f}   trace−retrace {mismatch:5.1f} nm   error {error:5.1f} mV   {warning or ''}")

stable = [r for r in rows if not r[3]]                 # leave out the gains at which the loop oscillates
best = min(stable, key=lambda r: r[1])
afm.integral_gain = best[0]
print(f"best: integral gain {best[0]} (trace and retrace agree within {best[1]:.1f} nm RMS)")
print("step height there:", afm.analyze("calibrate_scanner")["rows"][0]["text"], "(the pits are 180 nm deep)")
av.show(np.array([r[1] for r in rows]), "trace−retrace mismatch (nm) against integral gain")
